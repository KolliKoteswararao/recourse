-- Recourse SQLite WAL Journal Schema

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY NOT NULL,
    agent_id TEXT NOT NULL,
    delegator_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'COMMITTED', 'STAGED', 'ROLLED_BACK', 'CONFLICT', 'FAILED')),
    blast_writes_count INTEGER NOT NULL DEFAULT 0,
    blast_spend_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq_no INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    tool_name TEXT NOT NULL,
    lane TEXT NOT NULL CHECK (lane IN ('L0', 'L1', 'L2', 'L3')),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMMITTED', 'STAGED', 'APPROVED', 'REJECTED', 'ROLLED_BACK', 'CONFLICT', 'UNRESOLVED', 'BLOCKED')),
    request_json TEXT NOT NULL,
    before_snapshot_json TEXT,
    after_result_json TEXT,
    resource_key TEXT,
    resource_etag TEXT,
    compensator_json TEXT,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (run_id, seq_no)
);

CREATE INDEX IF NOT EXISTS idx_transactions_run_seq ON transactions (run_id, seq_no);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions (status);

CREATE TABLE IF NOT EXISTS receipts (
    id TEXT PRIMARY KEY NOT NULL,
    tx_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq_no INTEGER NOT NULL,
    policy_hash TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    signature_ed25519 TEXT NOT NULL,
    public_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (run_id, seq_no)
);

CREATE INDEX IF NOT EXISTS idx_receipts_run_seq ON receipts (run_id, seq_no);

CREATE TABLE IF NOT EXISTS read_snapshots (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    resource_key TEXT NOT NULL,
    etag_hash TEXT NOT NULL,
    captured_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_read_snapshots_run_resource ON read_snapshots (run_id, resource_key, captured_at DESC);
