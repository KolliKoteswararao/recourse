use crate::proxy::{DemoScenario, McpHeaders, ProxyEngine, ProxyError};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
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
use std::convert::Infallible;
use std::sync::Arc;
use tokio::sync::broadcast;
use tower_http::cors::CorsLayer;

#[derive(Clone)]
pub struct AppState {
    pub engine: Arc<ProxyEngine>,
}

pub fn build_router(engine: Arc<ProxyEngine>) -> Router {
    let state = AppState { engine };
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
        .layer(CorsLayer::permissive())
        .with_state(state)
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
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
                    let event = Event::default().event(ev.kind).data(data);
                    return Some((Ok::<Event, Infallible>(event), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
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

/// Helper to build a `ReceiptEngine` from `signing_key_env` or generate an ephemeral key.
pub fn load_or_generate_receipt_engine(signing_key_env: Option<&str>) -> ReceiptEngine {
    if let Some(env_name) = signing_key_env
        && let Ok(hex_seed) = std::env::var(env_name)
        && !hex_seed.trim().is_empty()
        && let Ok(engine) = ReceiptEngine::from_seed_hex(&hex_seed)
    {
        return engine;
    }
    ReceiptEngine::generate()
}
