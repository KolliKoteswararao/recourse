use crate::proxy::{McpHeaders, ProxyEngine};
use serde_json::Value;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tracing::error;

/// Runs Recourse as a newline-delimited JSON-RPC 2.0 MCP proxy over stdin/stdout (MCP `2025-11-25`).
pub async fn run_stdio_loop(engine: Arc<ProxyEngine>) -> std::io::Result<()> {
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let parsed: Result<Value, _> = serde_json::from_str(trimmed);
        let resp_value = match parsed {
            Ok(req) => {
                // JSON-RPC notifications have no `id` and expect no reply.
                if req.get("id").is_none() {
                    let _ = engine
                        .handle_mcp_jsonrpc(
                            McpHeaders {
                                protocol_version: Some("2025-11-25".to_string()),
                                ..Default::default()
                            },
                            req,
                        )
                        .await;
                    continue;
                }
                let resp = engine
                    .handle_mcp_jsonrpc(
                        McpHeaders {
                            protocol_version: Some("2025-11-25".to_string()),
                            ..Default::default()
                        },
                        req,
                    )
                    .await;
                resp.body
            }
            Err(err) => {
                error!(error = %err, "invalid JSON-RPC frame on stdio");
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("parse error: {err}") }
                })
            }
        };

        let out = serde_json::to_string(&resp_value).unwrap_or_else(|_| "{}".to_string());
        stdout.write_all(out.as_bytes()).await?;
        stdout.write_all(b"\n").await?;
        stdout.flush().await?;
    }

    Ok(())
}
