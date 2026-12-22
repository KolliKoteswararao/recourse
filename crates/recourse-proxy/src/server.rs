use crate::proxy::{DemoScenario, McpHeaders, ProxyEngine, ProxyError};
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::IntoResponse;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_core::Stream;
use recourse_compensator::CompensatorError;
use recourse_core::ReceiptEngine;
use recourse_store::StoreError;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use tokio::sync::{broadcast, watch};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tracing::warn;

pub const MAX_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MB

const DEFAULT_ALLOWED_ORIGINS: &[&str] = &[
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:4310",
    "http://127.0.0.1:4310",
];

#[derive(Clone)]
pub struct SecurityPolicyState {
    pub allowed_hosts: HashSet<String>,
    pub allowed_origins: HashSet<String>,
    pub admin_token: Option<String>,
}

impl SecurityPolicyState {
    pub fn from_config_and_env(engine: &ProxyEngine, admin_token: Option<String>) -> Self {
        let mut allowed_hosts: HashSet<String> = ["localhost", "127.0.0.1", "::1"]
            .into_iter()
            .map(ToString::to_string)
            .collect();
        for h in &engine.config.security.allowed_hosts {
            if let Some(norm) = normalize_host(h) {
                allowed_hosts.insert(norm);
            }
        }
        if let Ok(env_hosts) = std::env::var("RECOURSE_ALLOWED_HOSTS") {
            for h in env_hosts.split(',') {
                if let Some(norm) = normalize_host(h) {
                    allowed_hosts.insert(norm);
                }
            }
        }

        let mut allowed_origins: HashSet<String> = DEFAULT_ALLOWED_ORIGINS
            .iter()
            .map(|o| o.to_lowercase())
            .collect();
        for o in &engine.config.security.allowed_origins {
            let trimmed = o.trim().trim_end_matches('/').to_lowercase();
            if !trimmed.is_empty() {
                allowed_origins.insert(trimmed);
            }
        }
        if let Ok(env_origins) = std::env::var("RECOURSE_ALLOWED_ORIGINS") {
            for o in env_origins.split(',') {
                let trimmed = o.trim().trim_end_matches('/').to_lowercase();
                if !trimmed.is_empty() {
                    allowed_origins.insert(trimmed);
                }
            }
        }

        let token = admin_token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .or_else(|| {
                std::env::var("RECOURSE_ADMIN_TOKEN")
                    .ok()
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
            });

        Self {
            allowed_hosts,
            allowed_origins,
            admin_token: token,
        }
    }
}

/// Validates the bind address and enforces non-loopback authentication policy.
/// Refuses to bind to non-loopback hosts (such as `0.0.0.0`) unless an explicit
/// `RECOURSE_ADMIN_TOKEN` (or `--admin-token`) is configured.
pub fn resolve_bind_addr_and_auth(
    host_override: Option<&str>,
    port_override: Option<u16>,
    config_listen_addr: &str,
    admin_token: Option<&str>,
) -> Result<(SocketAddr, Option<String>), String> {
    let default_addr: SocketAddr = config_listen_addr
        .parse()
        .map_err(|e| format!("invalid proxy.listen_addr `{config_listen_addr}`: {e}"))?;

    let ip: IpAddr = match host_override {
        Some(h) if !h.trim().is_empty() => h
            .trim()
            .parse::<IpAddr>()
            .map_err(|e| format!("invalid --host IP address `{h}`: {e}"))?,
        _ => default_addr.ip(),
    };
    let port = port_override.unwrap_or_else(|| default_addr.port());
    let addr = SocketAddr::new(ip, port);

    let normalized_token = admin_token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());

    if !addr.ip().is_loopback() && normalized_token.is_none() {
        return Err(format!(
            "refusing to bind to non-loopback address `{addr}` without RECOURSE_ADMIN_TOKEN (or --admin-token) configured"
        ));
    }

    Ok((addr, normalized_token))
}

#[derive(Clone)]
pub struct AppState {
    pub engine: Arc<ProxyEngine>,
    pub security: Arc<SecurityPolicyState>,
    pub shutdown_rx: watch::Receiver<bool>,
}

pub fn build_router(engine: Arc<ProxyEngine>) -> Router {
    build_router_with_security(engine, None)
}

pub fn build_router_with_security(
    engine: Arc<ProxyEngine>,
    admin_token: Option<String>,
) -> Router {
    let (_tx, rx) = watch::channel(false);
    build_router_with_security_and_shutdown(engine, admin_token, rx)
}

pub fn build_router_with_security_and_shutdown(
    engine: Arc<ProxyEngine>,
    admin_token: Option<String>,
    shutdown_rx: watch::Receiver<bool>,
) -> Router {
    let security = Arc::new(SecurityPolicyState::from_config_and_env(
        &engine,
        admin_token,
    ));
    let cors_origins: Vec<HeaderValue> = security
        .allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(cors_origins))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            HeaderName::from_static("mcp-protocol-version"),
            HeaderName::from_static("mcp-method"),
            HeaderName::from_static("mcp-name"),
            HeaderName::from_static("x-recourse-run-id"),
            HeaderName::from_static("x-recourse-agent-id"),
            HeaderName::from_static("x-recourse-delegator-id"),
            HeaderName::from_static("idempotency-key"),
        ]);

    let state = AppState {
        engine,
        security: security.clone(),
        shutdown_rx,
    };
    Router::new()
        .route("/mcp", post(mcp_endpoint))
        .route("/demo-upstream/{service}", post(demo_upstream_endpoint))
        .route("/api/v1/health", get(health_endpoint))
        .route("/api/v1/policy", get(policy_endpoint))
        .route("/api/v1/runs", get(list_runs_endpoint))
        .route("/api/v1/runs/{id}", get(get_run_endpoint))
        .route("/api/v1/runs/{id}/verify", get(verify_run_endpoint))
        .route("/api/v1/runs/{id}/rollback", post(rollback_run_endpoint))
        .route("/api/v1/staging", get(list_staging_endpoint))
        .route(
            "/api/v1/staging/{tx_id}/approve",
            post(approve_staging_endpoint),
        )
        .route(
            "/api/v1/staging/{tx_id}/reject",
            post(reject_staging_endpoint),
        )
        .route("/api/v1/demo/trigger", post(trigger_demo_endpoint))
        .route("/api/v1/demo/state", get(demo_state_endpoint))
        .route("/api/v1/demo/mutate", post(demo_mutate_endpoint))
        .route("/api/v1/demo/reset", post(demo_reset_endpoint))
        .route("/api/v1/lockfile", get(lockfile_overview_endpoint))
        .route(
            "/api/v1/lockfile/approve/{alert_id}",
            post(lockfile_approve_endpoint),
        )
        .route("/api/v1/lockfile/reset", post(lockfile_reset_endpoint))
        .route("/api/v1/lockfile/verify", post(lockfile_verify_endpoint))
        .route("/api/v1/events", get(events_sse_endpoint))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(cors)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_guard_middleware,
        ))
        .with_state(state)
}

async fn security_guard_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> axum::response::Response {
    let path = req.uri().path();
    let headers = req.headers();

    // 1. DNS Rebinding Protection: strict Host header validation on every request (reject non-UTF-8).
    if let Some(raw_host) = headers.get(header::HOST) {
        let valid_host = raw_host
            .to_str()
            .ok()
            .and_then(normalize_host)
            .is_some_and(|host| state.security.allowed_hosts.contains(&host));
        if !valid_host {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "forbidden: disallowed Host header (DNS rebinding protection)" })),
            )
                .into_response();
        }
    }

    // 2. CSRF Protection: strict Origin header validation whenever an Origin header is present (reject non-UTF-8).
    if let Some(raw_origin) = headers.get(header::ORIGIN) {
        let valid_origin = raw_origin.to_str().ok().is_some_and(|origin_hdr| {
            let normalized_origin = origin_hdr.trim().trim_end_matches('/').to_lowercase();
            state.security.allowed_origins.contains(&normalized_origin)
        });
        if !valid_origin {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "forbidden: disallowed Origin header (CSRF protection)" })),
            )
                .into_response();
        }
    }

    // 3. Non-loopback / admin token Bearer enforcement on /mcp and /api/v1/* (preflight OPTIONS exempt).
    if req.method() != Method::OPTIONS
        && (path == "/mcp" || path.starts_with("/api/v1/"))
        && let Some(expected_token) = &state.security.admin_token
    {
        let auth_ok = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| raw.strip_prefix("Bearer "))
            .is_some_and(|provided| constant_time_eq(provided.as_bytes(), expected_token.as_bytes()));

        if !auth_ok {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "unauthorized: valid Bearer RECOURSE_ADMIN_TOKEN required" })),
            )
                .into_response();
        }
    }

    next.run(req).await
}

fn normalize_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('[') {
        let close = trimmed.find(']')?;
        return Some(trimmed.get(1..close)?.to_lowercase());
    }
    let host = match trimmed.split_once(':') {
        Some((h, _)) => h,
        None => trimmed,
    };
    let clean = host.trim_end_matches('.').to_lowercase();
    if clean.is_empty() { None } else { Some(clean) }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn mcp_endpoint(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let mcp_headers = McpHeaders {
        protocol_version: header_str(&headers, "mcp-protocol-version"),
        mcp_method: header_str(&headers, "mcp-method"),
        mcp_name: header_str(&headers, "mcp-name"),
        run_id: header_str(&headers, "x-recourse-run-id"),
        agent_id: header_str(&headers, "x-recourse-agent-id"),
        delegator_id: header_str(&headers, "x-recourse-delegator-id"),
    };

    let resp = state.engine.handle_mcp_jsonrpc(mcp_headers, payload).await;
    let status = StatusCode::from_u16(resp.status_code).unwrap_or(StatusCode::OK);
    let mut out_headers = HeaderMap::new();
    if let Ok(val) = HeaderValue::from_str(&resp.protocol_version) {
        out_headers.insert(HeaderName::from_static("mcp-protocol-version"), val);
    }
    if let Some(m) = resp.mcp_method
        && let Ok(val) = HeaderValue::from_str(&m)
    {
        out_headers.insert(HeaderName::from_static("mcp-method"), val);
    }
    if let Some(n) = resp.mcp_name
        && let Ok(val) = HeaderValue::from_str(&n)
    {
        out_headers.insert(HeaderName::from_static("mcp-name"), val);
    }
    (status, out_headers, Json(resp.body))
}

async fn demo_upstream_endpoint(
    State(state): State<AppState>,
    Path(service): Path<String>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let Some(demo) = &state.engine.demo else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "demo upstream not enabled; restart with --with-demo-upstream" })),
        );
    };

    let id = payload.get("id").cloned().unwrap_or(Value::Null);
    let method = payload.get("method").and_then(Value::as_str).unwrap_or("");
    if method == "tools/list" {
        let tools = demo.list_tools_for_service(&service).await;
        return (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": tools },
            })),
        );
    }
    if method != "tools/call" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("unsupported method `{method}`") }
            })),
        );
    }

    let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));
    let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    match demo.execute_tool(&service, tool, &args).await {
        Ok(res) => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": res.body,
            })),
        ),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32000, "message": err.to_string() }
            })),
        ),
    }
}

async fn health_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    Json(json!({
        "status": "ok",
        "service": "recourse-proxy",
        "version": env!("CARGO_PKG_VERSION"),
        "policy_hash": state.engine.policy_hash(),
        "public_key": state.engine.receipt_engine.public_key_hex(),
        "demo_upstream_enabled": state.engine.demo.is_some(),
        "protocol_versions": ["2026-07-28", "2025-11-25"],
    }))
}

async fn policy_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.engine.config.redacted_summary())
}

async fn list_runs_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    match state.engine.store.list_runs(100).await {
        Ok(runs) => (StatusCode::OK, Json(json!({ "runs": runs }))).into_response(),
        Err(err) => map_store_error(err),
    }
}

async fn get_run_endpoint(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.engine.store.get_run_detail(&id).await {
        Ok(Some(detail)) => (StatusCode::OK, Json(json!(detail))).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("run `{id}` not found") })),
        )
            .into_response(),
        Err(err) => map_store_error(err),
    }
}

async fn verify_run_endpoint(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.engine.store.get_run(&id).await {
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("run `{id}` not found") })),
            )
                .into_response();
        }
        Err(err) => return map_store_error(err),
        Ok(Some(_)) => {}
    }

    match state.engine.store.verify_run_chain(&id).await {
        Ok(report) => (StatusCode::OK, Json(json!(report))).into_response(),
        Err(err) => map_store_error(err),
    }
}

#[derive(Debug, Default, Deserialize)]
struct RollbackBody {
    #[serde(default)]
    force: bool,
}

async fn rollback_run_endpoint(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<RollbackBody>>,
) -> impl IntoResponse {
    let force = body.map(|b| b.force).unwrap_or(false);
    match state.engine.rollback_run(&id, force).await {
        Ok(report) => (StatusCode::OK, Json(json!(report))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

async fn list_staging_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    match state.engine.store.list_staged_transactions().await {
        Ok(items) => (StatusCode::OK, Json(json!({ "staged": items }))).into_response(),
        Err(err) => map_store_error(err),
    }
}

async fn approve_staging_endpoint(
    State(state): State<AppState>,
    Path(tx_id): Path<String>,
) -> impl IntoResponse {
    match state.engine.approve_staged(&tx_id).await {
        Ok(res) => (StatusCode::OK, Json(json!(res))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

#[derive(Debug, Default, Deserialize)]
struct RejectBody {
    reason: Option<String>,
}

async fn reject_staging_endpoint(
    State(state): State<AppState>,
    Path(tx_id): Path<String>,
    body: Option<Json<RejectBody>>,
) -> impl IntoResponse {
    let reason = body.and_then(|Json(b)| b.reason);
    match state
        .engine
        .reject_staged(&tx_id, reason.as_deref())
        .await
    {
        Ok(res) => (StatusCode::OK, Json(json!(res))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

#[derive(Debug, Deserialize)]
struct DemoTriggerBody {
    #[serde(default = "default_scenario")]
    scenario: DemoScenario,
}

fn default_scenario() -> DemoScenario {
    DemoScenario::Standard
}

async fn trigger_demo_endpoint(
    State(state): State<AppState>,
    body: Option<Json<DemoTriggerBody>>,
) -> impl IntoResponse {
    let scenario = body.map(|b| b.scenario).unwrap_or(DemoScenario::Standard);
    match state.engine.trigger_demo_scenario(scenario).await {
        Ok(res) => (StatusCode::OK, Json(json!(res))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

async fn demo_state_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    let Some(demo) = &state.engine.demo else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "demo upstream not enabled" })),
        )
            .into_response();
    };
    match demo.dump_state().await {
        Ok(snapshot) => (StatusCode::OK, Json(json!(snapshot))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct DemoMutateBody {
    id: String,
    values: Value,
}

async fn demo_mutate_endpoint(
    State(state): State<AppState>,
    Json(body): Json<DemoMutateBody>,
) -> impl IntoResponse {
    let Some(demo) = &state.engine.demo else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "demo upstream not enabled" })),
        )
            .into_response();
    };
    match demo.mutate_customer_external(&body.id, &body.values).await {
        Ok(res) => (StatusCode::OK, Json(json!(res))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

#[derive(Debug, Default, Deserialize)]
struct DemoResetBody {
    #[serde(default)]
    clear_runs: bool,
}

async fn demo_reset_endpoint(
    State(state): State<AppState>,
    body: Option<Json<DemoResetBody>>,
) -> impl IntoResponse {
    let clear_runs = body.map(|Json(b)| b.clear_runs).unwrap_or(false);
    if let Some(demo) = &state.engine.demo {
        if let Err(err) = demo.reset().await {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": err.to_string() })),
            )
                .into_response();
        }
    } else if !clear_runs {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "demo upstream not enabled" })),
        )
            .into_response();
    }

    if clear_runs {
        if let Err(err) = state.engine.store.clear_demo_records().await {
            return map_store_error(err);
        }
        let _ = state.engine.events_tx.send(crate::proxy::ProxyEvent {
            kind: "schema_lock_updated".to_string(),
            run_id: "system".to_string(),
            tx_id: None,
            payload: json!({ "reset": true, "clear_runs": true }),
            timestamp: chrono::Utc::now().to_rfc3339(),
        });
    }

    (
        StatusCode::OK,
        Json(json!({ "reset": true, "cleared_runs": clear_runs })),
    )
        .into_response()
}

async fn lockfile_overview_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    match state.engine.get_lockfile_overview().await {
        Ok(overview) => (StatusCode::OK, Json(json!(overview))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

#[derive(Debug, Default, Deserialize)]
struct ApproveAlertBody {
    approved_by: Option<String>,
}

async fn lockfile_approve_endpoint(
    State(state): State<AppState>,
    Path(alert_id): Path<String>,
    body: Option<Json<ApproveAlertBody>>,
) -> impl IntoResponse {
    let approved_by = body
        .and_then(|Json(b)| b.approved_by)
        .unwrap_or_else(|| "operator".to_string());
    match state.engine.approve_schema_alert(&alert_id, &approved_by).await {
        Ok(alert) => (StatusCode::OK, Json(json!({ "alert": alert }))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

async fn lockfile_reset_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    match state.engine.reset_lockfile_state().await {
        Ok(dismissed) => (
            StatusCode::OK,
            Json(json!({ "reset": true, "dismissed_alerts": dismissed })),
        )
            .into_response(),
        Err(err) => map_proxy_error(err),
    }
}

async fn lockfile_verify_endpoint(State(state): State<AppState>) -> impl IntoResponse {
    match state.engine.verify_lockfile_live().await {
        Ok(report) => (StatusCode::OK, Json(json!(report))).into_response(),
        Err(err) => map_proxy_error(err),
    }
}

async fn events_sse_endpoint(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.engine.events_tx.subscribe();
    let shutdown_rx = state.shutdown_rx.clone();
    let stream = futures_util::stream::unfold((rx, shutdown_rx), |(mut rx, mut shutdown_rx)| async move {
        loop {
            if *shutdown_rx.borrow() {
                return None;
            }
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    return None;
                }
                msg = rx.recv() => {
                    match msg {
                        Ok(ev) => {
                            let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
                            let event = Event::default().event(ev.kind).data(data);
                            return Some((Ok::<Event, Infallible>(event), (rx, shutdown_rx)));
                        }
                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                            warn!(skipped, "SSE client lagged behind broadcast channel; dropping oldest events");
                            continue;
                        }
                        Err(broadcast::error::RecvError::Closed) => return None,
                    }
                }
            }
        }
    });

    Sse::new(stream).keep_alive(KeepAlive::default())
}

fn header_str(headers: &HeaderMap, key: &str) -> Option<String> {
    headers
        .get(key)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string)
}

fn map_store_error(err: StoreError) -> axum::response::Response {
    let status = match err {
        StoreError::NotFound(_) => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(json!({ "error": err.to_string() }))).into_response()
}

fn map_proxy_error(err: ProxyError) -> axum::response::Response {
    let status = match &err {
        ProxyError::Store(StoreError::NotFound(_))
        | ProxyError::Compensator(CompensatorError::Store(StoreError::NotFound(_))) => {
            StatusCode::NOT_FOUND
        }
        ProxyError::Compensator(CompensatorError::NotStaged(_))
        | ProxyError::Compensator(CompensatorError::BlastRadiusExceeded(_))
        | ProxyError::DemoDisabled => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(json!({ "error": err.to_string() }))).into_response()
}

/// Resolves the dedicated user data directory path for persisting the Ed25519 signing key
/// outside the tracked workspace root. Respects `RECOURSE_SIGNING_KEY_FILE` when explicitly set.
pub fn default_signing_key_path() -> PathBuf {
    if let Ok(explicit) = std::env::var("RECOURSE_SIGNING_KEY_FILE") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.trim().is_empty()
    {
        return PathBuf::from(xdg).join("recourse").join("signing.key");
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA")
        && !local_app_data.trim().is_empty()
    {
        return PathBuf::from(local_app_data)
            .join("recourse")
            .join("signing.key");
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE"))
        && !home.trim().is_empty()
    {
        return PathBuf::from(home).join(".recourse").join("signing.key");
    }
    std::env::temp_dir().join("recourse").join("signing.key")
}

/// Loads the Ed25519 signing key from `signing_key_env` (defaulting to `RECOURSE_SIGNING_KEY`),
/// or loads/creates a persistent key file in a dedicated data directory outside the workspace root
/// with `0600` Unix permissions. Fails loudly if an explicitly supplied key is invalid.
pub fn load_or_generate_receipt_engine(
    signing_key_env: Option<&str>,
) -> Result<ReceiptEngine, String> {
    let env_name = signing_key_env.unwrap_or("RECOURSE_SIGNING_KEY");
    if let Ok(hex_seed) = std::env::var(env_name) {
        let trimmed = hex_seed.trim();
        if !trimmed.is_empty() {
            return ReceiptEngine::from_seed_hex(trimmed)
                .map_err(|e| format!("invalid Ed25519 key in env var `{env_name}`: {e}"));
        }
    }
    load_or_create_key_file(&default_signing_key_path())
}

/// Loads an Ed25519 seed from `path`, or generates and atomically persists a new one with
/// restrictive permissions (`0600` on Unix) so receipts stay tied to a stable signing key across restarts.
pub fn load_or_create_key_file(path: &FsPath) -> Result<ReceiptEngine, String> {
    if path.exists() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(path) {
                let mode = meta.permissions().mode() & 0o777;
                if mode & 0o077 != 0 {
                    warn!(
                        key_path = %path.display(),
                        mode = format!("{mode:o}"),
                        "Ed25519 signing key file has overly permissive permissions; recommend chmod 600"
                    );
                }
            }
        }
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("failed to read signing key file `{}`: {e}", path.display()))?;
        return ReceiptEngine::from_seed_hex(&raw)
            .map_err(|e| format!("invalid Ed25519 key in `{}`: {e}", path.display()));
    }

    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|e| {
                    format!(
                        "failed to create signing key directory `{}`: {e}",
                        parent.display()
                    )
                })?;
        }
        #[cfg(not(unix))]
        {
            std::fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "failed to create signing key directory `{}`: {e}",
                    parent.display()
                )
            })?;
        }
    }

    let engine = ReceiptEngine::generate();
    let seed_hex = engine.seed_hex();
    let tmp_path = path.with_extension(format!("key.tmp.{}", std::process::id()));

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| {
                format!(
                    "failed to create temp signing key file `{}`: {e}",
                    tmp_path.display()
                )
            })?;
        file.write_all(seed_hex.as_bytes()).map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            format!("failed to write temp signing key file: {e}")
        })?;
        file.sync_all().map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            format!("failed to sync temp signing key file: {e}")
        })?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp_path, seed_hex.as_bytes()).map_err(|e| {
            format!(
                "failed to write temp signing key file `{}`: {e}",
                tmp_path.display()
            )
        })?;
    }

    std::fs::rename(&tmp_path, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!(
            "failed to atomically persist signing key to `{}`: {e}",
            path.display()
        )
    })?;

    Ok(engine)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_file_persists_across_restarts_and_rejects_invalid_seed() {
        let dir = tempfile::tempdir().unwrap();
        let key_path = dir.path().join("recourse").join("signing.key");

        let e1 = load_or_create_key_file(&key_path).unwrap();
        let e2 = load_or_create_key_file(&key_path).unwrap();
        assert_eq!(e1.public_key_hex(), e2.public_key_hex());
        assert_eq!(e1.seed_hex(), e2.seed_hex());

        let bad_path = dir.path().join("bad.key");
        std::fs::write(&bad_path, "not-valid-hex").unwrap();
        assert!(load_or_create_key_file(&bad_path).is_err());
    }
}
