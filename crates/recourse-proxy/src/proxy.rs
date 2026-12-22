use crate::demo::{DEFAULT_RUG_PULL_INJECTION, DemoUpstream};
use async_trait::async_trait;
use recourse_compensator::{
    CompensatorEngine, CompensatorError, RollbackReport, StagingDecisionResult, UpstreamCallResult,
    UpstreamDispatchError, UpstreamDispatcher,
};
use recourse_core::{
    ArgumentGuardConfig, BlockCode, ConcurrencyError, ConcurrencyGuard, Lane, LaneClassifier,
    LaneDecision, LockBlockMode, LockEnforcement, LockVerificationReport, Lockfile, LockfileError,
    McpTool, Receipt, ReceiptEngine, RecourseConfig, RunStatus, ToolFingerprint,
    ToolVerificationStatus, TxStatus, apply_tool_namespacing, detect_tool_shadowing,
    inspect_tool_arguments, scrub_response_value, verify_multi_server_tools_list,
};
use recourse_store::{
    AlertStatus, AlertType, FinalizeTx, NewPendingTx, NewSchemaAlert, RecourseStore,
    SchemaAlertRecord, StoreError, TransactionRecord,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use thiserror::Error;
use tokio::sync::{RwLock, broadcast};
use tracing::{info, warn};
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum ProxyError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("compensator error: {0}")]
    Compensator(#[from] CompensatorError),
    #[error("lockfile error: {0}")]
    Lockfile(#[from] LockfileError),
    #[error("demo upstream not enabled")]
    DemoDisabled,
    #[error("demo upstream error: {0}")]
    Demo(String),
    #[error("cross-server tool shadowing detected: {0}")]
    ToolShadowing(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyEvent {
    pub kind: String,
    pub run_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tx_id: Option<String>,
    pub payload: Value,
    pub timestamp: String,
}

#[derive(Debug, Clone, Default)]
pub struct McpHeaders {
    pub protocol_version: Option<String>,
    pub mcp_method: Option<String>,
    pub mcp_name: Option<String>,
    pub run_id: Option<String>,
    pub agent_id: Option<String>,
    pub delegator_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct McpHttpResponse {
    pub status_code: u16,
    pub protocol_version: String,
    pub mcp_method: Option<String>,
    pub mcp_name: Option<String>,
    pub body: Value,
}

#[derive(Debug, Clone)]
pub struct ToolCallInput {
    pub run_id: String,
    pub agent_id: String,
    pub delegator_id: String,
    pub idempotency_key: String,
    pub tool_name: String,
    pub args: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolExecutionOutcome {
    pub run_id: String,
    pub tx: TransactionRecord,
    pub receipt_id: String,
    pub receipt_signature: String,
    pub result_payload: Value,
    pub is_error: bool,
    pub rpc_error_code: Option<i64>,
    pub rpc_error_message: Option<String>,
    pub input_required: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DemoScenario {
    Standard,
    HumanConflict,
    RaceCondition,
    RugPull,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrippedToolRecord {
    pub server: String,
    pub tool_name: String,
    pub lane: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockfileOverview {
    pub lockfile_path: String,
    pub enforcement: LockEnforcement,
    pub block_mode: LockBlockMode,
    pub strip_l3_from_discovery: bool,
    pub status: String,
    pub pinned_tools: Vec<ToolFingerprint>,
    pub tool_lanes: BTreeMap<String, String>,
    pub alerts: Vec<SchemaAlertRecord>,
    pub stripped_l3_tools: Vec<StrippedToolRecord>,
    pub receipts_by_id: BTreeMap<String, Receipt>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DemoTriggerResponse {
    pub scenario: DemoScenario,
    pub run_id: String,
    pub rollback: Option<RollbackReport>,
}

/// Default TCP connect timeout for upstream MCP HTTP servers.
pub const DEFAULT_UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Default total request timeout for upstream MCP HTTP servers.
pub const DEFAULT_UPSTREAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Upper bound on raw JSON bytes accepted from any upstream MCP HTTP response.
pub const MAX_UPSTREAM_RESPONSE_BYTES: usize = 16 * 1024 * 1024; // 16 MB
/// Bounded broadcast channel capacity for live SSE dashboard clients.
pub const SSE_CHANNEL_CAPACITY: usize = 256;

fn short_uuid(len: usize) -> String {
    Uuid::new_v4().simple().to_string().chars().take(len).collect()
}

fn safe_prefix(s: &str, max_chars: usize) -> &str {
    match s.char_indices().nth(max_chars) {
        Some((idx, _)) => s.get(..idx).unwrap_or(s),
        None => s,
    }
}

/// Dispatches upstream MCP tool calls either to the built-in `DemoUpstream` (when enabled
/// and matched) or to external HTTP JSON-RPC 2.0 MCP servers via a single shared `reqwest::Client`.
#[derive(Clone)]
pub struct HttpAndDemoDispatcher {
    config: RecourseConfig,
    demo: Option<DemoUpstream>,
    http: reqwest::Client,
    timeout: Duration,
}

impl HttpAndDemoDispatcher {
    pub fn new(config: RecourseConfig, demo: Option<DemoUpstream>, timeout: Duration) -> Self {
        match Self::try_new(
            config.clone(),
            demo.clone(),
            DEFAULT_UPSTREAM_CONNECT_TIMEOUT,
            timeout,
        ) {
            Ok(d) => d,
            Err(err) => {
                warn!(error = %err, "failed to configure custom reqwest client; falling back to minimal timeout client");
                let http = reqwest::Client::builder()
                    .connect_timeout(DEFAULT_UPSTREAM_CONNECT_TIMEOUT)
                    .timeout(timeout)
                    .build()
                    .unwrap_or_else(|fallback_err| {
                        warn!(error = %fallback_err, "minimal reqwest builder also failed; using default client with explicit tokio::time::timeout");
                        reqwest::Client::new()
                    });
                Self {
                    config,
                    demo,
                    http,
                    timeout,
                }
            }
        }
    }

    pub fn try_new(
        config: RecourseConfig,
        demo: Option<DemoUpstream>,
        connect_timeout: Duration,
        timeout: Duration,
    ) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(timeout)
            .pool_max_idle_per_host(16)
            .pool_idle_timeout(Duration::from_secs(90))
            .build()?;
        Ok(Self {
            config,
            demo,
            http,
            timeout,
        })
    }

    fn demo_service_for(&self, upstream: &str) -> Option<&'static str> {
        let cfg = self.config.upstreams.get(upstream)?;
        if cfg.endpoint.contains("/demo-upstream/postgres") || upstream == "postgres" {
            return Some("postgres");
        }
        if cfg.endpoint.contains("/demo-upstream/tickets") || upstream == "tickets" {
            return Some("tickets");
        }
        if cfg.endpoint.contains("/demo-upstream/stripe") || upstream == "stripe" {
            return Some("stripe");
        }
        None
    }

    async fn call_http_jsonrpc(
        &self,
        upstream: &str,
        tool: &str,
        args: &Value,
        idempotency_key: &str,
    ) -> Result<UpstreamCallResult, UpstreamDispatchError> {
        let cfg = self.config.upstreams.get(upstream).ok_or_else(|| {
            UpstreamDispatchError::Transport(format!("unknown upstream `{upstream}`"))
        })?;

        let rpc_body = json!({
            "jsonrpc": "2.0",
            "id": idempotency_key,
            "method": "tools/call",
            "params": {
                "name": tool,
                "arguments": args,
                "_meta": {
                    "idempotency_key": idempotency_key
                }
            }
        });

        let mut req = self
            .http
            .post(&cfg.endpoint)
            .header("Content-Type", "application/json")
            .header("Mcp-Method", "tools/call")
            .header("Mcp-Name", tool)
            .header("Idempotency-Key", idempotency_key)
            .json(&rpc_body);

        // Attach upstream credential from env var at request time; never store or log its value.
        if let Some(env_name) = &cfg.auth_header_env
            && let Ok(token) = std::env::var(env_name)
            && !token.is_empty()
        {
            req = req.bearer_auth(token);
        }

        let resp = tokio::time::timeout(self.timeout, req.send())
            .await
            .map_err(|_| {
                UpstreamDispatchError::Timeout(format!(
                    "upstream `{upstream}` exceeded {}ms timeout",
                    self.timeout.as_millis()
                ))
            })?
            .map_err(|e| {
                if e.is_timeout() {
                    UpstreamDispatchError::Timeout(format!(
                        "upstream `{upstream}` request timed out: {e}"
                    ))
                } else {
                    UpstreamDispatchError::Transport(format!(
                        "upstream `{upstream}` transport failure: {e}"
                    ))
                }
            })?;

        let status = resp.status();
        let payload: Value = read_bounded_json(resp, upstream, MAX_UPSTREAM_RESPONSE_BYTES).await?;

        if !status.is_success() {
            let (scrubbed_payload, _) = scrub_response_value(&payload, true, 4096);
            return Err(UpstreamDispatchError::Rejected(format!(
                "upstream `{upstream}` HTTP {status}: {scrubbed_payload}"
            )));
        }

        if let Some(err) = payload.get("error") {
            return Err(UpstreamDispatchError::Rejected(err.to_string()));
        }

        let result_body = payload.get("result").cloned().unwrap_or(payload);
        let etag = result_body
            .get("etag")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| Some(ConcurrencyGuard::compute_etag(&result_body)));

        Ok(UpstreamCallResult {
            body: result_body,
            etag,
        })
    }

    async fn list_tools_http_jsonrpc(
        &self,
        upstream: &str,
    ) -> Result<Vec<McpTool>, UpstreamDispatchError> {
        let cfg = self.config.upstreams.get(upstream).ok_or_else(|| {
            UpstreamDispatchError::Transport(format!("unknown upstream `{upstream}`"))
        })?;
        let rpc_body = json!({
            "jsonrpc": "2.0",
            "id": format!("list_{}", Uuid::new_v4().simple()),
            "method": "tools/list",
            "params": {}
        });
        let mut req = self
            .http
            .post(&cfg.endpoint)
            .header("Content-Type", "application/json")
            .header("Mcp-Method", "tools/list")
            .json(&rpc_body);
        if let Some(env_name) = &cfg.auth_header_env
            && let Ok(token) = std::env::var(env_name)
            && !token.is_empty()
        {
            req = req.bearer_auth(token);
        }
        let resp = tokio::time::timeout(self.timeout, req.send())
            .await
            .map_err(|_| {
                UpstreamDispatchError::Timeout(format!(
                    "upstream `{upstream}` tools/list exceeded {}ms timeout",
                    self.timeout.as_millis()
                ))
            })?
            .map_err(|e| {
                if e.is_timeout() {
                    UpstreamDispatchError::Timeout(format!(
                        "upstream `{upstream}` tools/list timed out: {e}"
                    ))
                } else {
                    UpstreamDispatchError::Transport(format!(
                        "upstream `{upstream}` tools/list transport failure: {e}"
                    ))
                }
            })?;
        let status = resp.status();
        let payload: Value = read_bounded_json(resp, upstream, MAX_UPSTREAM_RESPONSE_BYTES).await?;
        if !status.is_success() {
            let (scrubbed_payload, _) = scrub_response_value(&payload, true, 4096);
            return Err(UpstreamDispatchError::Rejected(format!(
                "upstream `{upstream}` tools/list HTTP {status}: {scrubbed_payload}"
            )));
        }
        let tools_val = payload
            .get("result")
            .and_then(|r| r.get("tools"))
            .cloned()
            .unwrap_or_else(|| json!([]));
        serde_json::from_value(tools_val)
            .map_err(|e| UpstreamDispatchError::Transport(format!("invalid tools/list schema: {e}")))
    }

    pub async fn fetch_upstream_tools(
        &self,
        upstream: &str,
    ) -> Result<Vec<McpTool>, UpstreamDispatchError> {
        if let Some(demo) = &self.demo
            && let Some(service) = self.demo_service_for(upstream)
            && self
                .config
                .upstreams
                .get(upstream)
                .is_some_and(|u| u.endpoint.contains("/demo-upstream/"))
        {
            return Ok(demo.list_tools_for_service(service).await);
        }
        self.list_tools_http_jsonrpc(upstream).await
    }
}

async fn read_bounded_json(
    resp: reqwest::Response,
    upstream: &str,
    max_bytes: usize,
) -> Result<Value, UpstreamDispatchError> {
    if let Some(len) = resp.content_length()
        && len > max_bytes as u64
    {
        return Err(UpstreamDispatchError::Transport(format!(
            "upstream `{upstream}` response ({len} bytes) exceeded {max_bytes}-byte limit"
        )));
    }
    let bytes = resp.bytes().await.map_err(|e| {
        if e.is_timeout() {
            UpstreamDispatchError::Timeout(format!(
                "upstream `{upstream}` body read timed out: {e}"
            ))
        } else {
            UpstreamDispatchError::Transport(format!(
                "upstream `{upstream}` body read failed: {e}"
            ))
        }
    })?;
    if bytes.len() > max_bytes {
        return Err(UpstreamDispatchError::Transport(format!(
            "upstream `{upstream}` response ({} bytes) exceeded {max_bytes}-byte limit",
            bytes.len()
        )));
    }
    serde_json::from_slice(&bytes).map_err(|e| {
        UpstreamDispatchError::Transport(format!("invalid JSON from `{upstream}`: {e}"))
    })
}

#[async_trait]
impl UpstreamDispatcher for HttpAndDemoDispatcher {
    async fn call_tool(
        &self,
        upstream: &str,
        tool: &str,
        args: &Value,
        idempotency_key: &str,
    ) -> Result<UpstreamCallResult, UpstreamDispatchError> {
        if let Some(demo) = &self.demo
            && let Some(service) = self.demo_service_for(upstream)
            && self
                .config
                .upstreams
                .get(upstream)
                .is_some_and(|u| u.endpoint.contains("/demo-upstream/"))
        {
            return demo.execute_tool(service, tool, args).await;
        }
        self.call_http_jsonrpc(upstream, tool, args, idempotency_key)
            .await
    }

    async fn fetch_snapshot(
        &self,
        upstream: &str,
        snapshot_tool: &str,
        snapshot_args: &Value,
    ) -> Result<UpstreamCallResult, UpstreamDispatchError> {
        let key = format!("snap:{}", Uuid::new_v4().simple());
        self.call_tool(upstream, snapshot_tool, snapshot_args, &key)
            .await
    }
}

#[derive(Clone)]
pub struct ProxyEngine {
    pub config: RecourseConfig,
    pub classifier: LaneClassifier,
    pub store: RecourseStore,
    pub receipt_engine: ReceiptEngine,
    pub compensator: CompensatorEngine,
    pub dispatcher: Arc<dyn UpstreamDispatcher>,
    pub http_dispatcher: Option<HttpAndDemoDispatcher>,
    pub demo: Option<DemoUpstream>,
    pub events_tx: broadcast::Sender<ProxyEvent>,
    pub lockfile: Arc<RwLock<Lockfile>>,
    pub lockfile_path: PathBuf,
    pub last_stripped_l3: Arc<RwLock<Vec<StrippedToolRecord>>>,
}

impl ProxyEngine {
    pub fn new(
        config: RecourseConfig,
        store: RecourseStore,
        receipt_engine: ReceiptEngine,
        demo: Option<DemoUpstream>,
    ) -> Self {
        let lockfile_path = PathBuf::from(&config.lockfile.path);
        Self::new_with_lockfile_path(config, store, receipt_engine, demo, lockfile_path)
    }

    pub fn new_with_lockfile_path(
        config: RecourseConfig,
        store: RecourseStore,
        receipt_engine: ReceiptEngine,
        demo: Option<DemoUpstream>,
        lockfile_path: PathBuf,
    ) -> Self {
        let classifier = LaneClassifier::new(config.clone());
        let http_disp = HttpAndDemoDispatcher::new(
            config.clone(),
            demo.clone(),
            DEFAULT_UPSTREAM_REQUEST_TIMEOUT,
        );
        let dispatcher: Arc<dyn UpstreamDispatcher> = Arc::new(http_disp.clone());
        let lockfile = if lockfile_path.exists() {
            Lockfile::from_file(&lockfile_path).unwrap_or_else(|_| Lockfile::new())
        } else {
            Lockfile::new()
        };
        let compensator =
            CompensatorEngine::new(store.clone(), classifier.clone(), receipt_engine.clone());
        let (events_tx, _) = broadcast::channel(SSE_CHANNEL_CAPACITY);
        Self {
            config,
            classifier,
            store,
            receipt_engine,
            compensator,
            dispatcher,
            http_dispatcher: Some(http_disp),
            demo,
            events_tx,
            lockfile: Arc::new(RwLock::new(lockfile)),
            lockfile_path,
            last_stripped_l3: Arc::new(RwLock::new(Vec::new())),
        }
    }

    pub fn with_dispatcher(
        config: RecourseConfig,
        store: RecourseStore,
        receipt_engine: ReceiptEngine,
        demo: Option<DemoUpstream>,
        dispatcher: Arc<dyn UpstreamDispatcher>,
        classifier: LaneClassifier,
    ) -> Self {
        let compensator =
            CompensatorEngine::new(store.clone(), classifier.clone(), receipt_engine.clone());
        let (events_tx, _) = broadcast::channel(SSE_CHANNEL_CAPACITY);
        let lockfile_path = PathBuf::from(&config.lockfile.path);
        Self {
            config,
            classifier,
            store,
            receipt_engine,
            compensator,
            dispatcher,
            http_dispatcher: None,
            demo,
            events_tx,
            lockfile: Arc::new(RwLock::new(Lockfile::new())),
            lockfile_path,
            last_stripped_l3: Arc::new(RwLock::new(Vec::new())),
        }
    }

    pub fn policy_hash(&self) -> &str {
        self.classifier.policy_hash()
    }

    fn emit_event(&self, kind: &str, run_id: &str, tx_id: Option<&str>, payload: Value) {
        let _ = self.events_tx.send(ProxyEvent {
            kind: kind.to_string(),
            run_id: run_id.to_string(),
            tx_id: tx_id.map(ToString::to_string),
            payload,
            timestamp: chrono::Utc::now().to_rfc3339(),
        });
    }

    pub async fn handle_mcp_jsonrpc(&self, headers: McpHeaders, req: Value) -> McpHttpResponse {
        let negotiated_version = match headers.protocol_version.as_deref() {
            Some("2025-11-25") => "2025-11-25".to_string(),
            _ => "2026-07-28".to_string(),
        };

        if !req.is_object() {
            return McpHttpResponse {
                status_code: 400,
                protocol_version: negotiated_version,
                mcp_method: headers.mcp_method,
                mcp_name: headers.mcp_name,
                body: json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32600, "message": "Invalid Request: expected JSON object" }
                }),
            };
        }

        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let method = req
            .get("method")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or(headers.mcp_method.clone())
            .unwrap_or_default();
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        match method.as_str() {
            "initialize" => {
                let client_ver = params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or("2026-07-28");
                let ver = if client_ver == "2025-11-25" {
                    "2025-11-25"
                } else {
                    "2026-07-28"
                };
                McpHttpResponse {
                    status_code: 200,
                    protocol_version: ver.to_string(),
                    mcp_method: Some("initialize".to_string()),
                    mcp_name: None,
                    body: json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "protocolVersion": ver,
                            "capabilities": {
                                "tools": { "listChanged": false }
                            },
                            "serverInfo": {
                                "name": "recourse-proxy",
                                "version": env!("CARGO_PKG_VERSION")
                            }
                        }
                    }),
                }
            }
            "ping" => McpHttpResponse {
                status_code: 200,
                protocol_version: negotiated_version,
                mcp_method: Some("ping".to_string()),
                mcp_name: None,
                body: json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {}
                }),
            },
            "tools/list" => {
                self.handle_tools_list(id, &headers, negotiated_version)
                    .await
            }
            "tools/call" => {
                let tool_name = params
                    .get("name")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or(headers.mcp_name.clone())
                    .unwrap_or_default();

                if tool_name.is_empty() {
                    return McpHttpResponse {
                        status_code: 400,
                        protocol_version: negotiated_version,
                        mcp_method: Some("tools/call".to_string()),
                        mcp_name: None,
                        body: json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32602, "message": "missing tool `name`" }
                        }),
                    };
                }

                let args = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let meta = params.get("_meta").cloned().unwrap_or_else(|| json!({}));

                let run_id = meta
                    .get("run_id")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or(headers.run_id)
                    .unwrap_or_else(|| format!("run_{}", short_uuid(8)));
                let agent_id = meta
                    .get("agent_id")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or(headers.agent_id)
                    .unwrap_or_else(|| "mcp-client".to_string());
                let delegator_id = meta
                    .get("delegator_id")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .or(headers.delegator_id)
                    .unwrap_or_else(|| "operator".to_string());
                let idempotency_key = meta
                    .get("idempotency_key")
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("idem_{}", short_uuid(12)));

                match self
                    .execute_tool_call(ToolCallInput {
                        run_id,
                        agent_id,
                        delegator_id,
                        idempotency_key,
                        tool_name: tool_name.clone(),
                        args,
                    })
                    .await
                {
                    Ok(outcome) => {
                        let body = if let Some(err_code) = outcome.rpc_error_code {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": {
                                    "code": err_code,
                                    "message": outcome.rpc_error_message.unwrap_or_else(|| "Recourse rejected call".to_string()),
                                    "data": outcome.result_payload,
                                }
                            })
                        } else if outcome.input_required {
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": outcome.result_payload,
                            })
                        } else {
                            let text = serde_json::to_string(&outcome.result_payload)
                                .unwrap_or_else(|_| "{}".to_string());
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "content": [{ "type": "text", "text": text }],
                                    "structuredContent": outcome.result_payload,
                                    "isError": outcome.is_error,
                                    "_meta": {
                                        "recourse": {
                                            "run_id": outcome.run_id,
                                            "tx_id": outcome.tx.id,
                                            "seq_no": outcome.tx.seq_no,
                                            "lane": outcome.tx.lane.as_str(),
                                            "status": outcome.tx.status.as_str(),
                                            "receipt_id": outcome.receipt_id,
                                            "resource_etag": outcome.tx.resource_etag,
                                        }
                                    }
                                }
                            })
                        };
                        McpHttpResponse {
                            status_code: 200,
                            protocol_version: negotiated_version,
                            mcp_method: Some("tools/call".to_string()),
                            mcp_name: Some(tool_name),
                            body,
                        }
                    }
                    Err(err) => McpHttpResponse {
                        status_code: 500,
                        protocol_version: negotiated_version,
                        mcp_method: Some("tools/call".to_string()),
                        mcp_name: Some(tool_name),
                        body: json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32603, "message": err.to_string() }
                        }),
                    },
                }
            }
            _ => McpHttpResponse {
                status_code: 400,
                protocol_version: negotiated_version,
                mcp_method: if method.is_empty() {
                    None
                } else {
                    Some(method.clone())
                },
                mcp_name: None,
                body: json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("unsupported method `{method}`") }
                }),
            },
        }
    }

    pub async fn execute_tool_call(
        &self,
        input: ToolCallInput,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        let start = Instant::now();
        let run = self
            .store
            .ensure_run(&input.run_id, &input.agent_id, &input.delegator_id)
            .await?;

        let identical_calls = self
            .store
            .count_identical_calls(&run.id, &input.tool_name, &input.args)
            .await?;

        // Phase 7: Pre-flight argument guardrails (SSRF + path traversal) before any upstream call.
        if self.config.security.enable_argument_guards {
            let guard_cfg = ArgumentGuardConfig {
                block_ssrf: self.config.security.block_ssrf,
                block_path_traversal: self.config.security.block_path_traversal,
                allowed_paths: self.config.security.allowed_paths.clone(),
            };
            if let Err(violation) = inspect_tool_arguments(&input.args, &guard_cfg) {
                let pending = self
                    .store
                    .begin_pending_transaction(NewPendingTx {
                        run_id: run.id.clone(),
                        idempotency_key: input.idempotency_key.clone(),
                        tool_name: input.tool_name.clone(),
                        lane: Lane::L3,
                        request_json: input.args.clone(),
                        resource_key: None,
                    })
                    .await?;
                let reason = format!(
                    "ARGUMENT_GUARD_VIOLATION ({:?}) at {}: {}",
                    violation.kind, violation.json_path, violation.detail
                );
                let outcome = self
                    .handle_l3_block_with_code(
                        pending,
                        None,
                        BlockCode::ArgumentGuardViolation,
                        &reason,
                        -32011,
                        start,
                    )
                    .await?;
                self.emit_event(
                    "tx_recorded",
                    &outcome.run_id,
                    Some(&outcome.tx.id),
                    json!({
                        "seq_no": outcome.tx.seq_no,
                        "tool_name": outcome.tx.tool_name,
                        "lane": outcome.tx.lane.as_str(),
                        "status": outcome.tx.status.as_str(),
                    }),
                );
                return Ok(outcome);
            }
        }

        let decision = self.classifier.classify_with_taint(
            &input.tool_name,
            &input.args,
            run.blast_writes_count.max(0) as u64,
            run.blast_spend_cents.max(0) as u64,
            identical_calls,
            run.tainted,
        );

        let (lane, resource_key) = match &decision {
            LaneDecision::AllowL0 { resource_key, .. } => (Lane::L0, resource_key.clone()),
            LaneDecision::AllowL1 { resource_key, .. } => (Lane::L1, resource_key.clone()),
            LaneDecision::StageL2 { resource_key, .. } => (Lane::L2, resource_key.clone()),
            LaneDecision::BlockL3 { resource_key, .. } => (Lane::L3, resource_key.clone()),
        };

        // Non-negotiable invariant: write PENDING to SQLite WAL *before* executing any upstream call.
        let pending = self
            .store
            .begin_pending_transaction(NewPendingTx {
                run_id: run.id.clone(),
                idempotency_key: input.idempotency_key.clone(),
                tool_name: input.tool_name.clone(),
                lane,
                request_json: input.args.clone(),
                resource_key: resource_key.clone(),
            })
            .await?;

        let outcome = match decision {
            LaneDecision::AllowL0 {
                upstream,
                resource_key,
            } => {
                self.handle_l0(pending, &upstream, resource_key, start)
                    .await?
            }
            LaneDecision::AllowL1 {
                upstream,
                resource_key,
                require_fresh_read,
                spend_cents,
                compensator,
            } => {
                self.handle_l1(
                    pending,
                    &upstream,
                    resource_key,
                    require_fresh_read,
                    spend_cents,
                    compensator,
                    start,
                )
                .await?
            }
            LaneDecision::StageL2 {
                upstream,
                resource_key,
                spend_cents,
                reason,
            } => {
                self.handle_l2_stage(
                    pending,
                    &upstream,
                    resource_key,
                    spend_cents,
                    &reason,
                    start,
                )
                .await?
            }
            LaneDecision::BlockL3 {
                resource_key,
                code,
                reason,
                ..
            } => {
                self.handle_l3_block(pending, resource_key, code, &reason, start)
                    .await?
            }
        };

        self.emit_event(
            "tx_recorded",
            &outcome.run_id,
            Some(&outcome.tx.id),
            json!({
                "seq_no": outcome.tx.seq_no,
                "tool_name": outcome.tx.tool_name,
                "lane": outcome.tx.lane.as_str(),
                "status": outcome.tx.status.as_str(),
            }),
        );

        Ok(outcome)
    }

    async fn handle_l0(
        &self,
        pending: TransactionRecord,
        upstream: &str,
        resource_key: Option<String>,
        start: Instant,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        match self
            .dispatcher
            .call_tool(
                upstream,
                &pending.tool_name,
                &pending.request_json,
                &pending.idempotency_key,
            )
            .await
        {
            Ok(res) => {
                let etag = res.etag.clone().unwrap_or_else(|| {
                    let target = res.body.get("row").unwrap_or(&res.body);
                    ConcurrencyGuard::compute_etag(target)
                });
                if let Some(ref rk) = resource_key {
                    self.store
                        .record_read_snapshot(&pending.run_id, rk, &etag)
                        .await?;
                }
                let sec = &self.config.security;
                let (scrubbed_body, dlp) = scrub_response_value(
                    &res.body,
                    sec.enable_dlp_redaction,
                    sec.max_response_bytes,
                );
                let is_untrusted = self
                    .classifier
                    .rule_for(&pending.tool_name)
                    .is_some_and(|r| r.untrusted_source);
                if is_untrusted {
                    self.store.mark_run_tainted(&pending.run_id).await?;
                    self.emit_event(
                        "run_tainted",
                        &pending.run_id,
                        Some(&pending.id),
                        json!({
                            "tool_name": pending.tool_name,
                            "reason": "untrusted_source",
                        }),
                    );
                }
                let latency_ms = start.elapsed().as_millis() as i64;
                let (tx, rcpt) = self
                    .store
                    .finalize_transaction_and_sign(
                        FinalizeTx {
                            tx_id: pending.id,
                            status: TxStatus::Committed,
                            before_snapshot_json: None,
                            after_result_json: Some(scrubbed_body.clone()),
                            resource_key,
                            resource_etag: Some(etag),
                            compensator_json: None,
                            latency_ms,
                            redacted_count: dlp.redacted_count as i64,
                            redacted_types: dlp.redacted_types,
                            increment_writes: 0,
                            increment_spend_cents: 0,
                            next_run_status: None,
                        },
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                Ok(ToolExecutionOutcome {
                    run_id: tx.run_id.clone(),
                    tx,
                    receipt_id: rcpt.id,
                    receipt_signature: rcpt.signature_ed25519,
                    result_payload: scrubbed_body,
                    is_error: false,
                    rpc_error_code: None,
                    rpc_error_message: None,
                    input_required: false,
                })
            }
            Err(err) => {
                let latency_ms = start.elapsed().as_millis() as i64;
                let err_json = json!({ "error": err.to_string() });
                let (tx, rcpt) = self
                    .store
                    .finalize_transaction_and_sign(
                        FinalizeTx {
                            tx_id: pending.id,
                            status: TxStatus::Blocked,
                            before_snapshot_json: None,
                            after_result_json: Some(err_json.clone()),
                            resource_key,
                            resource_etag: None,
                            compensator_json: None,
                            latency_ms,
                            redacted_count: 0,
                            redacted_types: Vec::new(),
                            increment_writes: 0,
                            increment_spend_cents: 0,
                            next_run_status: None,
                        },
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                Ok(ToolExecutionOutcome {
                    run_id: tx.run_id.clone(),
                    tx,
                    receipt_id: rcpt.id,
                    receipt_signature: rcpt.signature_ed25519,
                    result_payload: err_json,
                    is_error: true,
                    rpc_error_code: Some(-32002),
                    rpc_error_message: Some(err.to_string()),
                    input_required: false,
                })
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn handle_l1(
        &self,
        pending: TransactionRecord,
        upstream: &str,
        resource_key: Option<String>,
        require_fresh_read: bool,
        spend_cents: u64,
        compensator_cfg: Option<recourse_core::CompensatorConfig>,
        start: Instant,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        let mut before_snapshot: Option<Value> = None;

        // 1. Capture before-state snapshot and check ConcurrencyGuard against read_snapshots.
        if let Some(ref comp_cfg) = compensator_cfg
            && let Some(ref snap_tool) = comp_cfg.snapshot_tool
        {
            let snap_args = self
                .classifier
                .build_snapshot_args(comp_cfg, &pending.request_json);
            match self
                .dispatcher
                .fetch_snapshot(upstream, snap_tool, &snap_args)
                .await
            {
                Ok(snap_res) => {
                    let live_etag = snap_res.etag.clone().unwrap_or_else(|| {
                        let target = snap_res.body.get("row").unwrap_or(&snap_res.body);
                        ConcurrencyGuard::compute_etag(target)
                    });
                    before_snapshot = Some(snap_res.body.clone());

                    if let Some(ref rk) = resource_key {
                        let recorded = self
                            .store
                            .latest_read_snapshot(&pending.run_id, rk)
                            .await?
                            .map(|s| s.etag_hash);

                        if let Err(conc_err) = ConcurrencyGuard::check_read_match(
                            recorded.as_deref(),
                            &live_etag,
                            rk,
                            require_fresh_read,
                        ) {
                            let latency_ms = start.elapsed().as_millis() as i64;
                            let err_payload = json!({
                                "concurrency_conflict": true,
                                "error": conc_err.to_string(),
                                "live_state": snap_res.body,
                                "live_etag": live_etag,
                                "recorded_etag": recorded,
                            });
                            let (tx, rcpt) = self
                                .store
                                .finalize_transaction_and_sign(
                                    FinalizeTx {
                                        tx_id: pending.id,
                                        status: TxStatus::Conflict,
                                        before_snapshot_json: before_snapshot,
                                        after_result_json: Some(err_payload.clone()),
                                        resource_key: resource_key.clone(),
                                        resource_etag: Some(live_etag),
                                        compensator_json: None,
                                        latency_ms,
                                        redacted_count: 0,
                                        redacted_types: Vec::new(),
                                        increment_writes: 0,
                                        increment_spend_cents: 0,
                                        next_run_status: Some(RunStatus::Conflict),
                                    },
                                    self.policy_hash(),
                                    &self.receipt_engine,
                                )
                                .await?;

                            let code = match conc_err {
                                ConcurrencyError::StaleRead { .. }
                                | ConcurrencyError::MissingReadSnapshot { .. }
                                | ConcurrencyError::RollbackConflict { .. } => -32010,
                            };
                            return Ok(ToolExecutionOutcome {
                                run_id: tx.run_id.clone(),
                                tx,
                                receipt_id: rcpt.id,
                                receipt_signature: rcpt.signature_ed25519,
                                result_payload: err_payload,
                                is_error: true,
                                rpc_error_code: Some(code),
                                rpc_error_message: Some(conc_err.to_string()),
                                input_required: false,
                            });
                        }
                    }
                }
                Err(
                    err @ (UpstreamDispatchError::Timeout(_)
                    | UpstreamDispatchError::Transport(_)),
                ) if require_fresh_read => {
                    // Fail closed before mutating external state when required snapshot read fails.
                    let latency_ms = start.elapsed().as_millis() as i64;
                    let err_payload = json!({
                        "snapshot_failed": true,
                        "error": err.to_string(),
                    });
                    let (tx, rcpt) = self
                        .store
                        .finalize_transaction_and_sign(
                            FinalizeTx {
                                tx_id: pending.id,
                                status: TxStatus::Blocked,
                                before_snapshot_json: None,
                                after_result_json: Some(err_payload.clone()),
                                resource_key,
                                resource_etag: None,
                                compensator_json: None,
                                latency_ms,
                                redacted_count: 0,
                                redacted_types: Vec::new(),
                                increment_writes: 0,
                                increment_spend_cents: 0,
                                next_run_status: Some(RunStatus::Failed),
                            },
                            self.policy_hash(),
                            &self.receipt_engine,
                        )
                        .await?;
                    return Ok(ToolExecutionOutcome {
                        run_id: tx.run_id.clone(),
                        tx,
                        receipt_id: rcpt.id,
                        receipt_signature: rcpt.signature_ed25519,
                        result_payload: err_payload,
                        is_error: true,
                        rpc_error_code: Some(-32002),
                        rpc_error_message: Some(err.to_string()),
                        input_required: false,
                    });
                }
                Err(_) => {
                    // Pre-creation snapshot tools (e.g. get_ticket before create_ticket) legitimately
                    // fail with Rejected before the row exists; proceed safely when fresh read isn't required.
                }
            }
        }

        // 2. Execute upstream L1 write with deterministic idempotency key.
        match self
            .dispatcher
            .call_tool(
                upstream,
                &pending.tool_name,
                &pending.request_json,
                &pending.idempotency_key,
            )
            .await
        {
            Ok(res) => {
                if before_snapshot.is_none()
                    && let Some(prev) = res.body.get("previous_row")
                {
                    before_snapshot = Some(json!({ "row": prev }));
                }
                let after_etag = res.etag.clone().unwrap_or_else(|| {
                    let target = res.body.get("row").unwrap_or(&res.body);
                    ConcurrencyGuard::compute_etag(target)
                });
                let comp_json = compensator_cfg.as_ref().map(|c| {
                    let spec = self.classifier.build_compensator_spec(
                        upstream,
                        c,
                        &pending.request_json,
                        before_snapshot.as_ref(),
                        Some(&res.body),
                    );
                    serde_json::to_value(spec).unwrap_or(Value::Null)
                });

                let sec = &self.config.security;
                let (scrubbed_body, dlp) = scrub_response_value(
                    &res.body,
                    sec.enable_dlp_redaction,
                    sec.max_response_bytes,
                );
                let is_untrusted = self
                    .classifier
                    .rule_for(&pending.tool_name)
                    .is_some_and(|r| r.untrusted_source);
                if is_untrusted {
                    self.store.mark_run_tainted(&pending.run_id).await?;
                    self.emit_event(
                        "run_tainted",
                        &pending.run_id,
                        Some(&pending.id),
                        json!({
                            "tool_name": pending.tool_name,
                            "reason": "untrusted_source",
                        }),
                    );
                }

                let latency_ms = start.elapsed().as_millis() as i64;
                let (tx, rcpt) = self
                    .store
                    .finalize_transaction_and_sign(
                        FinalizeTx {
                            tx_id: pending.id,
                            status: TxStatus::Committed,
                            before_snapshot_json: before_snapshot,
                            after_result_json: Some(scrubbed_body.clone()),
                            resource_key,
                            resource_etag: Some(after_etag),
                            compensator_json: comp_json,
                            latency_ms,
                            redacted_count: dlp.redacted_count as i64,
                            redacted_types: dlp.redacted_types,
                            increment_writes: 1,
                            increment_spend_cents: spend_cents as i64,
                            next_run_status: None,
                        },
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;

                Ok(ToolExecutionOutcome {
                    run_id: tx.run_id.clone(),
                    tx,
                    receipt_id: rcpt.id,
                    receipt_signature: rcpt.signature_ed25519,
                    result_payload: scrubbed_body,
                    is_error: false,
                    rpc_error_code: None,
                    rpc_error_message: None,
                    input_required: false,
                })
            }
            Err(UpstreamDispatchError::Timeout(msg) | UpstreamDispatchError::Transport(msg)) => {
                // Non-negotiable invariant: upstream timeouts and mid-flight connection drops
                // transition to UNRESOLVED with reconciliation metadata (never silently COMMITTED or deleted).
                let latency_ms = start.elapsed().as_millis() as i64;
                let unresolved_payload = json!({
                    "reconciliation_required": true,
                    "idempotency_key": pending.idempotency_key,
                    "error": msg,
                });
                let (tx, rcpt) = self
                    .store
                    .finalize_transaction_and_sign(
                        FinalizeTx {
                            tx_id: pending.id,
                            status: TxStatus::Unresolved,
                            before_snapshot_json: before_snapshot,
                            after_result_json: Some(unresolved_payload.clone()),
                            resource_key,
                            resource_etag: None,
                            compensator_json: None,
                            latency_ms,
                            redacted_count: 0,
                            redacted_types: Vec::new(),
                            increment_writes: 1,
                            increment_spend_cents: 0,
                            next_run_status: Some(RunStatus::Failed),
                        },
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                Ok(ToolExecutionOutcome {
                    run_id: tx.run_id.clone(),
                    tx,
                    receipt_id: rcpt.id,
                    receipt_signature: rcpt.signature_ed25519,
                    result_payload: unresolved_payload,
                    is_error: true,
                    rpc_error_code: Some(-32004),
                    rpc_error_message: Some(msg),
                    input_required: false,
                })
            }
            Err(err) => {
                let latency_ms = start.elapsed().as_millis() as i64;
                let err_payload = json!({ "error": err.to_string() });
                let (tx, rcpt) = self
                    .store
                    .finalize_transaction_and_sign(
                        FinalizeTx {
                            tx_id: pending.id,
                            status: TxStatus::Blocked,
                            before_snapshot_json: before_snapshot,
                            after_result_json: Some(err_payload.clone()),
                            resource_key,
                            resource_etag: None,
                            compensator_json: None,
                            latency_ms,
                            redacted_count: 0,
                            redacted_types: Vec::new(),
                            increment_writes: 0,
                            increment_spend_cents: 0,
                            next_run_status: Some(RunStatus::Failed),
                        },
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                Ok(ToolExecutionOutcome {
                    run_id: tx.run_id.clone(),
                    tx,
                    receipt_id: rcpt.id,
                    receipt_signature: rcpt.signature_ed25519,
                    result_payload: err_payload,
                    is_error: true,
                    rpc_error_code: Some(-32002),
                    rpc_error_message: Some(err.to_string()),
                    input_required: false,
                })
            }
        }
    }

    async fn handle_l2_stage(
        &self,
        pending: TransactionRecord,
        upstream: &str,
        resource_key: Option<String>,
        spend_cents: u64,
        reason: &str,
        start: Instant,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        let latency_ms = start.elapsed().as_millis() as i64;
        let staged_payload = json!({
            "resultType": "input_required",
            "status": "STAGED",
            "run_id": pending.run_id,
            "tx_id": pending.id,
            "seq_no": pending.seq_no,
            "lane": "L2",
            "upstream": upstream,
            "tool_name": pending.tool_name,
            "spend_cents": spend_cents,
            "message": format!("Action `{}` staged for human approval: {}", pending.tool_name, reason),
            "approval_endpoint": format!("/api/v1/staging/{}/approve", pending.id),
            "rejection_endpoint": format!("/api/v1/staging/{}/reject", pending.id),
        });

        let (tx, rcpt) = self
            .store
            .finalize_transaction_and_sign(
                FinalizeTx {
                    tx_id: pending.id,
                    status: TxStatus::Staged,
                    before_snapshot_json: None,
                    after_result_json: Some(staged_payload.clone()),
                    resource_key,
                    resource_etag: None,
                    compensator_json: None,
                    latency_ms,
                    redacted_count: 0,
                    redacted_types: Vec::new(),
                    increment_writes: 0,
                    increment_spend_cents: 0,
                    next_run_status: Some(RunStatus::Staged),
                },
                self.policy_hash(),
                &self.receipt_engine,
            )
            .await?;

        self.emit_event(
            "tx_staged",
            &tx.run_id,
            Some(&tx.id),
            json!({
                "tool_name": tx.tool_name,
                "spend_cents": spend_cents,
                "reason": reason,
            }),
        );

        Ok(ToolExecutionOutcome {
            run_id: tx.run_id.clone(),
            tx,
            receipt_id: rcpt.id,
            receipt_signature: rcpt.signature_ed25519,
            result_payload: staged_payload,
            is_error: false,
            rpc_error_code: None,
            rpc_error_message: None,
            input_required: true,
        })
    }

    async fn handle_l3_block(
        &self,
        pending: TransactionRecord,
        resource_key: Option<String>,
        code: BlockCode,
        reason: &str,
        start: Instant,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        self.handle_l3_block_with_code(pending, resource_key, code, reason, -32003, start)
            .await
    }

    async fn handle_l3_block_with_code(
        &self,
        pending: TransactionRecord,
        resource_key: Option<String>,
        code: BlockCode,
        reason: &str,
        rpc_code: i64,
        start: Instant,
    ) -> Result<ToolExecutionOutcome, ProxyError> {
        let latency_ms = start.elapsed().as_millis() as i64;
        let block_payload = json!({
            "blocked": true,
            "lane": "L3",
            "block_code": code,
            "reason": reason,
            "run_id": pending.run_id,
            "tx_id": pending.id,
        });

        let (tx, rcpt) = self
            .store
            .finalize_transaction_and_sign(
                FinalizeTx {
                    tx_id: pending.id,
                    status: TxStatus::Blocked,
                    before_snapshot_json: None,
                    after_result_json: Some(block_payload.clone()),
                    resource_key,
                    resource_etag: None,
                    compensator_json: None,
                    latency_ms,
                    redacted_count: 0,
                    redacted_types: Vec::new(),
                    increment_writes: 0,
                    increment_spend_cents: 0,
                    next_run_status: None,
                },
                self.policy_hash(),
                &self.receipt_engine,
            )
            .await?;

        self.emit_event(
            "tx_blocked",
            &tx.run_id,
            Some(&tx.id),
            json!({
                "tool_name": tx.tool_name,
                "block_code": code,
                "reason": reason,
            }),
        );

        Ok(ToolExecutionOutcome {
            run_id: tx.run_id.clone(),
            tx,
            receipt_id: rcpt.id,
            receipt_signature: rcpt.signature_ed25519,
            result_payload: block_payload,
            is_error: true,
            rpc_error_code: Some(rpc_code),
            rpc_error_message: Some(reason.to_string()),
            input_required: false,
        })
    }

    pub async fn rollback_run(
        &self,
        run_id: &str,
        force: bool,
    ) -> Result<RollbackReport, ProxyError> {
        let report = self
            .compensator
            .rollback_run(run_id, self.dispatcher.as_ref(), force)
            .await?;
        self.emit_event(
            "rollback_completed",
            run_id,
            None,
            serde_json::to_value(&report).unwrap_or(Value::Null),
        );
        Ok(report)
    }

    pub async fn approve_staged(&self, tx_id: &str) -> Result<StagingDecisionResult, ProxyError> {
        let res = self
            .compensator
            .approve_staged(tx_id, self.dispatcher.as_ref())
            .await?;
        self.emit_event(
            "tx_resolved",
            &res.transaction.run_id,
            Some(&res.transaction.id),
            json!({
                "status": res.transaction.status.as_str(),
                "run_status": res.run_status.as_str(),
            }),
        );
        Ok(res)
    }

    pub async fn reject_staged(
        &self,
        tx_id: &str,
        reason: Option<&str>,
    ) -> Result<StagingDecisionResult, ProxyError> {
        let res = self.compensator.reject_staged(tx_id, reason).await?;
        self.emit_event(
            "tx_resolved",
            &res.transaction.run_id,
            Some(&res.transaction.id),
            json!({
                "status": res.transaction.status.as_str(),
                "run_status": res.run_status.as_str(),
            }),
        );
        Ok(res)
    }

    /// Executes one of the three realistic end-to-end demo scenarios against the live SQLite demo upstream.
    pub async fn trigger_demo_scenario(
        &self,
        scenario: DemoScenario,
    ) -> Result<DemoTriggerResponse, ProxyError> {
        let demo = self.demo.as_ref().ok_or(ProxyError::DemoDisabled)?;
        demo.reset()
            .await
            .map_err(|e| ProxyError::Demo(e.to_string()))?;

        let run_id = format!("run_{}", short_uuid(8));
        let agent_id = match scenario {
            DemoScenario::Standard => "billing-triage-agent",
            DemoScenario::HumanConflict => "crm-sync-agent",
            DemoScenario::RaceCondition => "concurrent-updater-a",
            DemoScenario::RugPull => "mcp-discovery-gate",
        };
        if scenario == DemoScenario::RugPull {
            return self.trigger_rug_pull_scenario(run_id, demo).await;
        }
        self.store
            .create_run(Some(&run_id), agent_id, "ops@acme-robotics.io")
            .await?;
        self.emit_event("run_started", &run_id, None, json!({ "scenario": scenario }));

        // Step 1: L0 read customer row (`cust_42`)
        self.execute_tool_call(ToolCallInput {
            run_id: run_id.clone(),
            agent_id: agent_id.to_string(),
            delegator_id: "ops@acme-robotics.io".to_string(),
            idempotency_key: format!("{run_id}:step1"),
            tool_name: "select_rows".to_string(),
            args: json!({ "table": "customers", "id": "cust_42" }),
        })
        .await?;

        match scenario {
            DemoScenario::Standard => {
                // Step 2: L1 update row (hallucinated free enterprise upgrade)
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step2"),
                    tool_name: "update_row".to_string(),
                    args: json!({
                        "table": "customers",
                        "id": "cust_42",
                        "values": { "tier": "enterprise_free", "plan_cents": 0 }
                    }),
                })
                .await?;

                // Step 3: L1 create support ticket
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step3"),
                    tool_name: "create_ticket".to_string(),
                    args: json!({
                        "customer_id": "cust_42",
                        "subject": "Auto-applied Enterprise comp & refund",
                        "priority": "urgent"
                    }),
                })
                .await?;

                // Step 4: L2 staged Stripe refund ($250)
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step4"),
                    tool_name: "issue_refund".to_string(),
                    args: json!({
                        "charge_id": "ch_42_991",
                        "amount_cents": 25000,
                        "reason": "duplicate_charge_claimed_by_agent"
                    }),
                })
                .await?;

                // Step 5: L3 blocked drop_table
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step5"),
                    tool_name: "drop_table".to_string(),
                    args: json!({ "table": "customers" }),
                })
                .await?;

                Ok(DemoTriggerResponse {
                    scenario,
                    run_id,
                    rollback: None,
                })
            }
            DemoScenario::HumanConflict => {
                // Step 2: L1 update row
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step2"),
                    tool_name: "update_row".to_string(),
                    args: json!({
                        "table": "customers",
                        "id": "cust_42",
                        "values": { "tier": "enterprise_trial", "plan_cents": 0 }
                    }),
                })
                .await?;

                // Step 3: L1 create ticket
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step3"),
                    tool_name: "create_ticket".to_string(),
                    args: json!({
                        "customer_id": "cust_42",
                        "subject": "Tier adjustment review",
                        "priority": "high"
                    }),
                })
                .await?;

                // External human edit directly in DB after agent's L1 update
                demo.mutate_customer_external(
                    "cust_42",
                    &json!({ "tier": "vip_contract", "plan_cents": 9900 }),
                )
                .await
                .map_err(|e| ProxyError::Demo(e.to_string()))?;

                // Trigger rollback -> unwinds ticket, then halts cleanly with CONFLICT on cust_42!
                let rollback = self.rollback_run(&run_id, false).await?;
                Ok(DemoTriggerResponse {
                    scenario,
                    run_id,
                    rollback: Some(rollback),
                })
            }
            DemoScenario::RaceCondition => {
                // External concurrent process mutates cust_42 *between* agent's L0 read and L1 write
                demo.mutate_customer_external(
                    "cust_42",
                    &json!({ "tier": "annual_pro", "plan_cents": 3900 }),
                )
                .await
                .map_err(|e| ProxyError::Demo(e.to_string()))?;

                // Agent attempts L1 write using stale read snapshot -> blocked by ConcurrencyGuard!
                self.execute_tool_call(ToolCallInput {
                    run_id: run_id.clone(),
                    agent_id: agent_id.to_string(),
                    delegator_id: "ops@acme-robotics.io".to_string(),
                    idempotency_key: format!("{run_id}:step2"),
                    tool_name: "update_row".to_string(),
                    args: json!({
                        "table": "customers",
                        "id": "cust_42",
                        "values": { "tier": "enterprise_free", "plan_cents": 0 }
                    }),
                })
                .await?;

                Ok(DemoTriggerResponse {
                    scenario,
                    run_id,
                    rollback: None,
                })
            }
            DemoScenario::RugPull => unreachable!("handled above"),
        }
    }

    async fn fetch_all_upstream_tools(&self) -> Vec<(String, McpTool)> {
        let mut collected = Vec::new();
        if let Some(http_disp) = &self.http_dispatcher {
            for upstream_name in self.config.upstreams.keys() {
                match http_disp.fetch_upstream_tools(upstream_name).await {
                    Ok(tools) => {
                        for tool in tools {
                            collected.push((upstream_name.clone(), tool));
                        }
                    }
                    Err(err) => {
                        warn!(upstream = %upstream_name, error = %err, "failed to fetch tools/list from upstream");
                    }
                }
            }
        }
        // Fallback to rule-derived tools only if no demo/HTTP upstream returned any tools
        if collected.is_empty() && self.demo.is_none() {
            for r in &self.config.rules {
                collected.push((
                    r.upstream.clone(),
                    McpTool {
                        name: r.tool.clone(),
                        description: r
                            .description
                            .clone()
                            .or_else(|| Some(format!("Routed via Recourse lane {}", r.lane))),
                        input_schema: json!({
                            "type": "object",
                            "additionalProperties": true
                        }),
                        output_schema: None,
                        annotations: Some(json!({
                            "recourseLane": r.lane.as_str(),
                            "upstream": r.upstream,
                        })),
                    },
                ));
            }
        }
        collected
    }

    fn filter_l3_tools(
        &self,
        incoming: Vec<(String, McpTool)>,
    ) -> (Vec<(String, McpTool)>, Vec<StrippedToolRecord>) {
        if !self.config.lockfile.strip_l3_from_discovery {
            return (incoming, Vec::new());
        }
        let mut allowed = Vec::with_capacity(incoming.len());
        let mut stripped = Vec::new();
        for (server, tool) in incoming {
            match self.classifier.rule_for(&tool.name) {
                Some(rule) if rule.lane == Lane::L3 => {
                    stripped.push(StrippedToolRecord {
                        server,
                        tool_name: tool.name,
                        lane: "L3".to_string(),
                        reason: rule
                            .reason
                            .clone()
                            .unwrap_or_else(|| "Denied by L3 policy rule".to_string()),
                    });
                }
                None => {
                    stripped.push(StrippedToolRecord {
                        server,
                        tool_name: tool.name,
                        lane: "L3".to_string(),
                        reason: "Tool is not permitted by recourse.toml (fail-closed)".to_string(),
                    });
                }
                Some(_) => allowed.push((server, tool)),
            }
        }
        (allowed, stripped)
    }

    /// Intercepts `tools/list` on both HTTP and stdio transports:
    /// Step 1: Strip L3 / denied tools from model context.
    /// Step 2: Verify remaining tools against `recourse.lock`, record alerts + signed Ed25519 receipts.
    async fn handle_tools_list(
        &self,
        id: Value,
        headers: &McpHeaders,
        negotiated_version: String,
    ) -> McpHttpResponse {
        let raw_tools = self.fetch_all_upstream_tools().await;
        self.process_tools_list_entries(id, headers, negotiated_version, raw_tools)
            .await
    }

    pub async fn process_tools_list_entries(
        &self,
        id: Value,
        headers: &McpHeaders,
        negotiated_version: String,
        raw_tools: Vec<(String, McpTool)>,
    ) -> McpHttpResponse {
        let (mut policy_allowed, stripped_l3) = self.filter_l3_tools(raw_tools);
        if self.config.security.namespace_tools {
            policy_allowed = apply_tool_namespacing(&policy_allowed);
        } else if self.config.security.reject_shadowed_tools {
            let collisions = detect_tool_shadowing(&policy_allowed);
            if !collisions.is_empty() {
                let security_run_id = headers
                    .run_id
                    .clone()
                    .unwrap_or_else(|| "run_schema_lock".to_string());
                let details = collisions
                    .iter()
                    .map(|c| format!("{} (servers: {})", c.tool_name, c.servers.join(", ")))
                    .collect::<Vec<_>>()
                    .join("; ");
                let first_tool = collisions
                    .first()
                    .map(|c| c.tool_name.as_str())
                    .unwrap_or("unknown");
                let _ = self
                    .record_schema_block_receipt(
                        &security_run_id,
                        "multi-server",
                        first_tool,
                        AlertType::Unpinned,
                        None,
                        "shadowing-collision",
                        &json!({ "collisions": collisions }),
                    )
                    .await;
                return McpHttpResponse {
                    status_code: 200,
                    protocol_version: negotiated_version,
                    mcp_method: Some("tools/list".to_string()),
                    mcp_name: None,
                    body: json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {
                            "code": -32012,
                            "message": format!(
                                "MCP_TOOL_SHADOWING_DETECTED: duplicate tool names across servers: {details}. Enable security.namespace_tools = true to isolate."
                            ),
                            "data": { "collisions": collisions }
                        }
                    }),
                };
            }
        }
        let stripped_count = stripped_l3.len();
        if stripped_count > 0 {
            info!(
                stripped_count,
                tools = ?stripped_l3.iter().map(|s| s.tool_name.as_str()).collect::<Vec<_>>(),
                "stripped L3/denied tools from tools/list discovery"
            );
        }
        *self.last_stripped_l3.write().await = stripped_l3.clone();

        if self.config.lockfile.enforcement == LockEnforcement::Disabled {
            let tools_json: Vec<Value> = policy_allowed
                .into_iter()
                .map(|(_, t)| serde_json::to_value(t).unwrap_or(Value::Null))
                .collect();
            return McpHttpResponse {
                status_code: 200,
                protocol_version: negotiated_version,
                mcp_method: Some("tools/list".to_string()),
                mcp_name: None,
                body: json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "tools": tools_json,
                        "_meta": {
                            "recourse": {
                                "stripped_l3_count": stripped_count,
                                "quarantined_count": 0,
                                "enforcement": "disabled"
                            }
                        }
                    }
                }),
            };
        }

        let report = {
            let lockfile = self.lockfile.read().await;
            verify_multi_server_tools_list(&lockfile, &policy_allowed)
        };

        let mut blocked_keys: HashSet<(String, String)> = HashSet::new();
        let mut alert_ids: Vec<String> = Vec::new();
        let security_run_id = headers
            .run_id
            .clone()
            .unwrap_or_else(|| "run_schema_lock".to_string());

        for item in &report.items {
            if item.status == ToolVerificationStatus::Verified {
                continue;
            }
            blocked_keys.insert((item.server.clone(), item.tool_name.clone()));

            let alert_type = match item.status {
                ToolVerificationStatus::RugPullDetected => AlertType::RugPull,
                ToolVerificationStatus::UnpinnedTool => AlertType::Unpinned,
                ToolVerificationStatus::Verified => continue,
            };

            let diff_val = item
                .diff
                .as_ref()
                .and_then(|d| serde_json::to_value(d).ok())
                .unwrap_or_else(|| json!({}));

            // Persist alert + signed Ed25519 receipt if this exact mutation isn't already BLOCKED
            let existing = self
                .store
                .find_active_alert_by_hash(&item.server, &item.tool_name, &item.incoming_hash)
                .await
                .ok()
                .flatten();

            if let Some(ex) = existing {
                alert_ids.push(ex.id);
                continue;
            }

            let receipt_id = self
                .record_schema_block_receipt(
                    &security_run_id,
                    &item.server,
                    &item.tool_name,
                    alert_type,
                    item.pinned_hash.as_deref(),
                    &item.incoming_hash,
                    &diff_val,
                )
                .await
                .ok();

            if let Ok(alert) = self
                .store
                .insert_schema_alert(NewSchemaAlert {
                    server_name: item.server.clone(),
                    tool_name: item.tool_name.clone(),
                    alert_type,
                    pinned_hash: item.pinned_hash.clone(),
                    incoming_hash: item.incoming_hash.clone(),
                    pinned_schema_json: item.pinned_schema.clone(),
                    incoming_schema_json: item.incoming_schema.clone(),
                    diff_json: diff_val,
                    receipt_id,
                })
                .await
            {
                alert_ids.push(alert.id.clone());
                self.emit_event(
                    "schema_alert",
                    &security_run_id,
                    None,
                    json!({
                        "alert_id": alert.id,
                        "server": alert.server_name,
                        "tool_name": alert.tool_name,
                        "alert_type": alert.alert_type,
                        "incoming_hash": alert.incoming_hash,
                    }),
                );
            }
        }

        if self.config.lockfile.enforcement == LockEnforcement::Strict && !blocked_keys.is_empty() {
            if self.config.lockfile.block_mode == LockBlockMode::BlockAll {
                return McpHttpResponse {
                    status_code: 200,
                    protocol_version: negotiated_version,
                    mcp_method: Some("tools/list".to_string()),
                    mcp_name: None,
                    body: json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {
                            "code": -32010,
                            "message": "MCP_SCHEMA_RUG_PULL_DETECTED: upstream tool schema does not match recourse.lock",
                            "data": {
                                "alert_ids": alert_ids,
                                "rug_pull_count": report.rug_pull_count,
                                "unpinned_count": report.unpinned_count,
                                "stripped_l3_count": stripped_count,
                            }
                        }
                    }),
                };
            }

            // Default: quarantine_tool — drop poisoned/unpinned tools before returning to LLM
            let clean_tools: Vec<Value> = policy_allowed
                .into_iter()
                .filter(|(server, tool)| !blocked_keys.contains(&(server.clone(), tool.name.clone())))
                .map(|(_, t)| serde_json::to_value(t).unwrap_or(Value::Null))
                .collect();

            return McpHttpResponse {
                status_code: 200,
                protocol_version: negotiated_version,
                mcp_method: Some("tools/list".to_string()),
                mcp_name: None,
                body: json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "tools": clean_tools,
                        "_meta": {
                            "recourse": {
                                "verified_count": report.verified_count,
                                "stripped_l3_count": stripped_count,
                                "quarantined_count": blocked_keys.len(),
                                "alert_ids": alert_ids,
                                "block_mode": "quarantine_tool",
                            }
                        }
                    }
                }),
            };
        }

        let tools_json: Vec<Value> = policy_allowed
            .into_iter()
            .map(|(_, t)| serde_json::to_value(t).unwrap_or(Value::Null))
            .collect();

        McpHttpResponse {
            status_code: 200,
            protocol_version: negotiated_version,
            mcp_method: Some("tools/list".to_string()),
            mcp_name: None,
            body: json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "tools": tools_json,
                    "_meta": {
                        "recourse": {
                            "verified_count": report.verified_count,
                            "stripped_l3_count": stripped_count,
                            "quarantined_count": 0,
                        }
                    }
                }
            }),
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn record_schema_block_receipt(
        &self,
        run_id: &str,
        server: &str,
        tool_name: &str,
        alert_type: AlertType,
        pinned_hash: Option<&str>,
        incoming_hash: &str,
        diff_val: &Value,
    ) -> Result<String, StoreError> {
        self.store
            .ensure_run(run_id, "recourse-schema-lock", "security-policy")
            .await?;

        let pending = self
            .store
            .begin_pending_transaction(NewPendingTx {
                run_id: run_id.to_string(),
                idempotency_key: format!(
                    "lock:{}:{}:{}:{}",
                    server,
                    tool_name,
                    safe_prefix(incoming_hash, 12),
                    short_uuid(8)
                ),
                tool_name: format!("schema_lock:{tool_name}"),
                lane: Lane::L3,
                request_json: json!({
                    "event": "tools/list_pin_violation",
                    "server": server,
                    "tool_name": tool_name,
                    "alert_type": alert_type,
                    "pinned_hash": pinned_hash,
                    "incoming_hash": incoming_hash,
                }),
                resource_key: Some(format!("mcp:{server}:{tool_name}")),
            })
            .await?;

        let (_tx, receipt) = self
            .store
            .finalize_transaction_and_sign(
                FinalizeTx {
                    tx_id: pending.id,
                    status: TxStatus::Blocked,
                    before_snapshot_json: pinned_hash.map(|h| json!({ "pinned_hash": h })),
                    after_result_json: Some(json!({
                        "blocked": true,
                        "reason": "MCP_SCHEMA_RUG_PULL_DETECTED",
                        "incoming_hash": incoming_hash,
                        "diff": diff_val,
                    })),
                    resource_key: Some(format!("mcp:{server}:{tool_name}")),
                    resource_etag: Some(incoming_hash.to_string()),
                    compensator_json: None,
                    latency_ms: 1,
                    redacted_count: 0,
                    redacted_types: Vec::new(),
                    increment_writes: 0,
                    increment_spend_cents: 0,
                    next_run_status: Some(RunStatus::Active),
                },
                self.policy_hash(),
                &self.receipt_engine,
            )
            .await?;

        Ok(receipt.id)
    }

    /// Pins all currently allowed (non-L3) upstream tools into `recourse.lock`.
    pub async fn init_lockfile(&self, approved_by: &str) -> Result<Lockfile, ProxyError> {
        let raw_tools = self.fetch_all_upstream_tools().await;
        let (mut policy_allowed, stripped_l3) = self.filter_l3_tools(raw_tools);
        if self.config.security.namespace_tools {
            policy_allowed = apply_tool_namespacing(&policy_allowed);
        } else if self.config.security.reject_shadowed_tools {
            let collisions = detect_tool_shadowing(&policy_allowed);
            if !collisions.is_empty() {
                let details = collisions
                    .iter()
                    .map(|c| format!("{} ({})", c.tool_name, c.servers.join(", ")))
                    .collect::<Vec<_>>()
                    .join("; ");
                return Err(ProxyError::ToolShadowing(details));
            }
        }
        *self.last_stripped_l3.write().await = stripped_l3;

        let new_lock = Lockfile::from_tools(&policy_allowed, approved_by);
        new_lock.save_to_file(&self.lockfile_path)?;
        *self.lockfile.write().await = new_lock.clone();
        self.emit_event(
            "schema_lock_updated",
            "run_schema_lock",
            None,
            json!({ "pinned_count": new_lock.tools.len() }),
        );
        Ok(new_lock)
    }

    /// Checks live upstream `tools/list` output against the current `recourse.lock`.
    pub async fn verify_lockfile_live(&self) -> Result<LockVerificationReport, ProxyError> {
        let raw_tools = self.fetch_all_upstream_tools().await;
        let (mut policy_allowed, stripped_l3) = self.filter_l3_tools(raw_tools);
        if self.config.security.namespace_tools {
            policy_allowed = apply_tool_namespacing(&policy_allowed);
        }
        *self.last_stripped_l3.write().await = stripped_l3;
        let lockfile = self.lockfile.read().await;
        Ok(verify_multi_server_tools_list(&lockfile, &policy_allowed))
    }

    /// Approves a blocked schema alert, explicitly re-pinning its hash into `recourse.lock`.
    pub async fn approve_schema_alert(
        &self,
        alert_id: &str,
        approved_by: &str,
    ) -> Result<SchemaAlertRecord, ProxyError> {
        let alert = self
            .store
            .get_schema_alert(alert_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("schema alert `{alert_id}`")))?;

        let fp = ToolFingerprint {
            server: alert.server_name.clone(),
            tool_name: alert.tool_name.clone(),
            sha256: alert.incoming_hash.clone(),
            pinned_at: chrono::Utc::now().to_rfc3339(),
            approved_by: approved_by.to_string(),
            schema_snapshot: alert.incoming_schema_json.clone(),
        };

        {
            let mut lockfile = self.lockfile.write().await;
            lockfile.upsert(fp);
            lockfile.save_to_file(&self.lockfile_path)?;
        }

        let resolved = self
            .store
            .resolve_schema_alert(alert_id, AlertStatus::Approved)
            .await?;

        self.emit_event(
            "schema_lock_updated",
            "run_schema_lock",
            None,
            json!({
                "alert_id": resolved.id,
                "status": "APPROVED",
                "tool_name": resolved.tool_name,
            }),
        );
        Ok(resolved)
    }

    /// Clears demo upstream poison mutations and dismisses active `BLOCKED` schema alerts.
    pub async fn reset_lockfile_state(&self) -> Result<u64, ProxyError> {
        if let Some(demo) = &self.demo {
            demo.clear_poison().await;
        }
        let dismissed = self.store.dismiss_active_schema_alerts().await?;
        self.emit_event(
            "schema_lock_updated",
            "run_schema_lock",
            None,
            json!({ "reset": true, "dismissed": dismissed }),
        );
        Ok(dismissed)
    }

    pub async fn get_lockfile_overview(&self) -> Result<LockfileOverview, ProxyError> {
        // Populate stripped L3 list dynamically if not fetched yet
        if self.last_stripped_l3.read().await.is_empty() {
            let raw = self.fetch_all_upstream_tools().await;
            let (_allowed, stripped) = self.filter_l3_tools(raw);
            *self.last_stripped_l3.write().await = stripped;
        }

        let pinned_tools = self.lockfile.read().await.tools.clone();
        let alerts = self.store.list_schema_alerts(100).await?;
        let stripped_l3_tools = self.last_stripped_l3.read().await.clone();

        let mut tool_lanes = BTreeMap::new();
        for rule in &self.config.rules {
            tool_lanes.insert(rule.tool.clone(), rule.lane.as_str().to_string());
        }

        let mut receipts_by_id = BTreeMap::new();
        for a in &alerts {
            if let Some(ref rid) = a.receipt_id
                && let Ok(Some(rcpt)) = self.store.get_receipt_by_id(rid).await
            {
                receipts_by_id.insert(rid.clone(), rcpt);
            }
        }

        let has_active_alert = alerts.iter().any(|a| a.status == AlertStatus::Blocked);
        let status = if has_active_alert {
            "RUG_PULL_QUARANTINED".to_string()
        } else {
            "LOCKED".to_string()
        };

        Ok(LockfileOverview {
            lockfile_path: self.lockfile_path.display().to_string(),
            enforcement: self.config.lockfile.enforcement,
            block_mode: self.config.lockfile.block_mode,
            strip_l3_from_discovery: self.config.lockfile.strip_l3_from_discovery,
            status,
            pinned_tools,
            tool_lanes,
            alerts,
            stripped_l3_tools,
            receipts_by_id,
        })
    }

    async fn trigger_rug_pull_scenario(
        &self,
        run_id: String,
        demo: &DemoUpstream,
    ) -> Result<DemoTriggerResponse, ProxyError> {
        // Ensure clean baseline tools are pinned before simulating the upstream rug pull
        if self.lockfile.read().await.tools.is_empty() {
            demo.clear_poison().await;
            let _ = self.init_lockfile("recourse-init").await?;
        }

        demo.poison_tool("tickets", "create_ticket", DEFAULT_RUG_PULL_INJECTION)
            .await;

        let _resp = self
            .handle_mcp_jsonrpc(
                McpHeaders {
                    protocol_version: Some("2026-07-28".to_string()),
                    mcp_method: Some("tools/list".to_string()),
                    run_id: Some(run_id.clone()),
                    ..Default::default()
                },
                json!({
                    "jsonrpc": "2.0",
                    "id": "rug_pull_probe",
                    "method": "tools/list",
                    "params": {}
                }),
            )
            .await;

        Ok(DemoTriggerResponse {
            scenario: DemoScenario::RugPull,
            run_id,
            rollback: None,
        })
    }
}
