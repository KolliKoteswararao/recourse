-- Phase 6: MCP Schema Pinning & Rug-Pull Alert Ledger

CREATE TABLE IF NOT EXISTS schema_alerts (
    id TEXT PRIMARY KEY NOT NULL,
    server_name TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    alert_type TEXT NOT NULL CHECK (alert_type IN ('RUG_PULL', 'UNPINNED')),
    pinned_hash TEXT,
    incoming_hash TEXT NOT NULL,
    pinned_schema_json TEXT,
    incoming_schema_json TEXT NOT NULL,
    diff_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('BLOCKED', 'APPROVED', 'DISMISSED')),
    receipt_id TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_schema_alerts_status ON schema_alerts (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_schema_alerts_server_tool ON schema_alerts (server_name, tool_name);
