use chrono::{DateTime, Utc};
use recourse_core::{
    GENESIS_HASH, Lane, Receipt, ReceiptEngine, ReceiptVerificationInput, RunStatus,
    TransactionPayload, TxStatus, VerificationReport, canonical_json_string,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Row, SqlitePool};
use std::collections::HashMap;
use std::str::FromStr;
use std::time::Duration;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Sqlx(#[from] sqlx::Error),
    #[error("migration error: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
    #[error("json serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid enum value `{0}` in database")]
    InvalidEnum(String),
    #[error("record not found: {0}")]
    NotFound(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRecord {
    pub id: String,
    pub agent_id: String,
    pub delegator_id: String,
    pub status: RunStatus,
    pub blast_writes_count: i64,
    pub blast_spend_cents: i64,
    #[serde(default)]
    pub tainted: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionRecord {
    pub id: String,
    pub run_id: String,
    pub seq_no: i64,
    pub idempotency_key: String,
    pub tool_name: String,
    pub lane: Lane,
    pub status: TxStatus,
    pub request_json: Value,
    pub before_snapshot_json: Option<Value>,
    pub after_result_json: Option<Value>,
    pub resource_key: Option<String>,
    pub resource_etag: Option<String>,
    pub compensator_json: Option<Value>,
    pub latency_ms: i64,
    #[serde(default)]
    pub redacted_count: i64,
    #[serde(default)]
    pub redacted_types: Vec<String>,
    pub created_at: DateTime<Utc>,
}

impl TransactionRecord {
    pub fn to_payload(&self) -> TransactionPayload {
        TransactionPayload {
            tx_id: self.id.clone(),
            run_id: self.run_id.clone(),
            seq_no: self.seq_no,
            idempotency_key: self.idempotency_key.clone(),
            tool_name: self.tool_name.clone(),
            lane: self.lane,
            status: self.status,
            request_json: self.request_json.clone(),
            before_snapshot_json: self.before_snapshot_json.clone(),
            after_result_json: self.after_result_json.clone(),
            resource_key: self.resource_key.clone(),
            resource_etag: self.resource_etag.clone(),
            compensator_json: self.compensator_json.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadSnapshotRecord {
    pub id: String,
    pub run_id: String,
    pub resource_key: String,
    pub etag_hash: String,
    pub captured_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunDetail {
    pub run: RunRecord,
    pub transactions: Vec<TransactionRecord>,
    pub receipts: Vec<Receipt>,
    pub read_snapshots: Vec<ReadSnapshotRecord>,
    pub verification: VerificationReport,
}

#[derive(Debug, Clone)]
pub struct NewPendingTx {
    pub run_id: String,
    pub idempotency_key: String,
    pub tool_name: String,
    pub lane: Lane,
    pub request_json: Value,
    pub resource_key: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AlertType {
    RugPull,
    Unpinned,
}

impl AlertType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::RugPull => "RUG_PULL",
            Self::Unpinned => "UNPINNED",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "RUG_PULL" => Some(Self::RugPull),
            "UNPINNED" => Some(Self::Unpinned),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AlertStatus {
    Blocked,
    Approved,
    Dismissed,
}

impl AlertStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Blocked => "BLOCKED",
            Self::Approved => "APPROVED",
            Self::Dismissed => "DISMISSED",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "BLOCKED" => Some(Self::Blocked),
            "APPROVED" => Some(Self::Approved),
            "DISMISSED" => Some(Self::Dismissed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchemaAlertRecord {
    pub id: String,
    pub server_name: String,
    pub tool_name: String,
    pub alert_type: AlertType,
    pub pinned_hash: Option<String>,
    pub incoming_hash: String,
    pub pinned_schema_json: Option<Value>,
    pub incoming_schema_json: Value,
    pub diff_json: Value,
    pub status: AlertStatus,
    pub receipt_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct NewSchemaAlert {
    pub server_name: String,
    pub tool_name: String,
    pub alert_type: AlertType,
    pub pinned_hash: Option<String>,
    pub incoming_hash: String,
    pub pinned_schema_json: Option<Value>,
    pub incoming_schema_json: Value,
    pub diff_json: Value,
    pub receipt_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FinalizeTx {
    pub tx_id: String,
    pub status: TxStatus,
    pub before_snapshot_json: Option<Value>,
    pub after_result_json: Option<Value>,
    pub resource_key: Option<String>,
    pub resource_etag: Option<String>,
    pub compensator_json: Option<Value>,
    pub latency_ms: i64,
    pub redacted_count: i64,
    pub redacted_types: Vec<String>,
    pub increment_writes: i64,
    pub increment_spend_cents: i64,
    pub next_run_status: Option<RunStatus>,
}

#[derive(Clone)]
pub struct RecourseStore {
    pool: SqlitePool,
}

impl RecourseStore {
    pub async fn connect(database_url: &str) -> Result<Self, StoreError> {
        let is_memory = database_url.contains(":memory:");
        let options = SqliteConnectOptions::from_str(database_url)?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_millis(5000));

        let max_conns = if is_memory { 1 } else { 8 };
        let pool = SqlitePoolOptions::new()
            .max_connections(max_conns)
            .after_connect(|conn, _meta| {
                Box::pin(async move {
                    sqlx::query("PRAGMA synchronous = NORMAL;")
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query("PRAGMA busy_timeout = 5000;")
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query("PRAGMA foreign_keys = ON;")
                        .execute(&mut *conn)
                        .await?;
                    Ok(())
                })
            })
            .connect_with(options)
            .await?;

        // Explicitly ensure WAL journal mode on file-backed SQLite databases (returns "memory" on :memory:).
        sqlx::query("PRAGMA journal_mode = WAL;")
            .execute(&pool)
            .await?;

        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Self { pool })
    }

    /// Checkpoints the SQLite WAL journal back into the main database file and truncates `-wal`.
    pub async fn checkpoint_wal(&self) -> Result<(), StoreError> {
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE);")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Closes the underlying SQLite connection pool after draining in-flight queries.
    pub async fn close(&self) {
        self.pool.close().await;
    }

    /// Recovers any transactions left in `PENDING` state after an abrupt crash/kill by
    /// transitioning them to `UNRESOLVED` with a chained signed receipt so operators can
    /// inspect and reconcile them safely. Never marks orphaned writes `COMMITTED` or deletes them.
    pub async fn recover_in_flight_transactions(
        &self,
        policy_hash: &str,
        engine: &ReceiptEngine,
    ) -> Result<usize, StoreError> {
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let rows = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions
             WHERE status = 'PENDING'
             ORDER BY run_id ASC, seq_no ASC",
        )
        .fetch_all(&mut *db_tx)
        .await?;

        let now_str = Utc::now().to_rfc3339();
        let mut recovered = 0usize;
        for row in rows {
            let mut tx_rec = row_to_tx(row)?;
            let unresolved_payload = serde_json::json!({
                "reconciliation_required": true,
                "idempotency_key": tx_rec.idempotency_key,
                "reason": "process restarted while transaction was PENDING in WAL",
            });
            tx_rec.status = TxStatus::Unresolved;
            tx_rec.after_result_json = Some(unresolved_payload);
            let after_str = tx_rec.after_result_json.as_ref().map(canonical_json_string);

            sqlx::query("UPDATE transactions SET status = 'UNRESOLVED', after_result_json = ? WHERE id = ?")
                .bind(&after_str)
                .bind(&tx_rec.id)
                .execute(&mut *db_tx)
                .await?;

            sqlx::query(
                "UPDATE runs SET status = 'FAILED', updated_at = ? WHERE id = ? AND status = 'ACTIVE'",
            )
            .bind(&now_str)
            .bind(&tx_rec.run_id)
            .execute(&mut *db_tx)
            .await?;

            insert_chained_receipt(&mut db_tx, &tx_rec, policy_hash, engine).await?;
            recovered += 1;
        }

        db_tx.commit().await?;
        Ok(recovered)
    }

    pub async fn in_memory() -> Result<Self, StoreError> {
        Self::connect("sqlite::memory:").await
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn create_run(
        &self,
        run_id: Option<&str>,
        agent_id: &str,
        delegator_id: &str,
    ) -> Result<RunRecord, StoreError> {
        let id = run_id
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("run_{}", short_uuid(8)));
        let now = Utc::now();
        let now_str = now.to_rfc3339();

        sqlx::query(
            "INSERT INTO runs (id, agent_id, delegator_id, status, blast_writes_count, blast_spend_cents, tainted, created_at, updated_at)
             VALUES (?, ?, ?, 'ACTIVE', 0, 0, 0, ?, ?)",
        )
        .bind(&id)
        .bind(agent_id)
        .bind(delegator_id)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;

        Ok(RunRecord {
            id,
            agent_id: agent_id.to_string(),
            delegator_id: delegator_id.to_string(),
            status: RunStatus::Active,
            blast_writes_count: 0,
            blast_spend_cents: 0,
            tainted: false,
            created_at: now,
            updated_at: now,
        })
    }

    pub async fn ensure_run(
        &self,
        run_id: &str,
        agent_id: &str,
        delegator_id: &str,
    ) -> Result<RunRecord, StoreError> {
        let now_str = Utc::now().to_rfc3339();
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "INSERT OR IGNORE INTO runs (id, agent_id, delegator_id, status, blast_writes_count, blast_spend_cents, tainted, created_at, updated_at)
             VALUES (?, ?, ?, 'ACTIVE', 0, 0, 0, ?, ?)",
        )
        .bind(run_id)
        .bind(agent_id)
        .bind(delegator_id)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&mut *db_tx)
        .await?;

        let row = sqlx::query(
            "SELECT id, agent_id, delegator_id, status, blast_writes_count, blast_spend_cents, tainted, created_at, updated_at
             FROM runs WHERE id = ?",
        )
        .bind(run_id)
        .fetch_optional(&mut *db_tx)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("run `{run_id}`")))?;
        db_tx.commit().await?;
        row_to_run(row)
    }

    pub async fn get_run(&self, run_id: &str) -> Result<Option<RunRecord>, StoreError> {
        let row = sqlx::query(
            "SELECT id, agent_id, delegator_id, status, blast_writes_count, blast_spend_cents, tainted, created_at, updated_at
             FROM runs WHERE id = ?",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?;

        row.map(row_to_run).transpose()
    }

    pub async fn list_runs(&self, limit: i64) -> Result<Vec<RunRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, agent_id, delegator_id, status, blast_writes_count, blast_spend_cents, tainted, created_at, updated_at
             FROM runs ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_run).collect()
    }

    pub async fn mark_run_tainted(&self, run_id: &str) -> Result<(), StoreError> {
        let now_str = Utc::now().to_rfc3339();
        let res = sqlx::query("UPDATE runs SET tainted = 1, updated_at = ? WHERE id = ?")
            .bind(&now_str)
            .bind(run_id)
            .execute(&self.pool)
            .await?;
        if res.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("run `{run_id}`")));
        }
        Ok(())
    }

    pub async fn update_run_status(
        &self,
        run_id: &str,
        status: RunStatus,
    ) -> Result<(), StoreError> {
        let now_str = Utc::now().to_rfc3339();
        let res = sqlx::query("UPDATE runs SET status = ?, updated_at = ? WHERE id = ?")
            .bind(status.as_str())
            .bind(&now_str)
            .bind(run_id)
            .execute(&self.pool)
            .await?;

        if res.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("run `{run_id}`")));
        }
        Ok(())
    }

    pub async fn add_run_blast_usage(
        &self,
        run_id: &str,
        writes_delta: i64,
        spend_cents_delta: i64,
    ) -> Result<(), StoreError> {
        let now_str = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE runs
             SET blast_writes_count = blast_writes_count + ?,
                 blast_spend_cents = blast_spend_cents + ?,
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(writes_delta)
        .bind(spend_cents_delta)
        .bind(&now_str)
        .bind(run_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn count_staged_for_run(&self, run_id: &str) -> Result<i64, StoreError> {
        let row = sqlx::query(
            "SELECT COUNT(*) as cnt FROM transactions WHERE run_id = ? AND status = 'STAGED'",
        )
        .bind(run_id)
        .fetch_one(&self.pool)
        .await?;
        let cnt: i64 = row.try_get("cnt")?;
        Ok(cnt)
    }

    pub async fn count_identical_calls(
        &self,
        run_id: &str,
        tool_name: &str,
        request_json: &Value,
    ) -> Result<u64, StoreError> {
        let canonical = canonical_json_string(request_json);
        let row = sqlx::query(
            "SELECT COUNT(*) as cnt FROM transactions
             WHERE run_id = ? AND tool_name = ? AND request_json = ? AND status != 'BLOCKED'",
        )
        .bind(run_id)
        .bind(tool_name)
        .bind(&canonical)
        .fetch_one(&self.pool)
        .await?;

        let cnt: i64 = row.try_get("cnt")?;
        Ok(cnt.max(0) as u64)
    }

    /// Writes a `PENDING` transaction record into the SQLite WAL *before* executing any upstream call.
    /// Uses `BEGIN IMMEDIATE` so concurrent writers serialize cleanly on `busy_timeout` instead of
    /// triggering SQLite snapshot-upgrade `SQLITE_BUSY` deadlocks or `seq_no` collisions.
    pub async fn begin_pending_transaction(
        &self,
        input: NewPendingTx,
    ) -> Result<TransactionRecord, StoreError> {
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;

        let seq_row = sqlx::query(
            "SELECT COALESCE(MAX(seq_no), 0) + 1 AS next_seq FROM transactions WHERE run_id = ?",
        )
        .bind(&input.run_id)
        .fetch_one(&mut *db_tx)
        .await?;
        let seq_no: i64 = seq_row.try_get("next_seq")?;

        let id = format!("tx_{}", short_uuid(12));
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let canonical_req = canonical_json_string(&input.request_json);

        sqlx::query(
            "INSERT INTO transactions
             (id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json, resource_key, latency_ms, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 0, ?)",
        )
        .bind(&id)
        .bind(&input.run_id)
        .bind(seq_no)
        .bind(&input.idempotency_key)
        .bind(&input.tool_name)
        .bind(input.lane.as_str())
        .bind(&canonical_req)
        .bind(&input.resource_key)
        .bind(&now_str)
        .execute(&mut *db_tx)
        .await?;

        db_tx.commit().await?;

        Ok(TransactionRecord {
            id,
            run_id: input.run_id,
            seq_no,
            idempotency_key: input.idempotency_key,
            tool_name: input.tool_name,
            lane: input.lane,
            status: TxStatus::Pending,
            request_json: serde_json::from_str(&canonical_req)?,
            before_snapshot_json: None,
            after_result_json: None,
            resource_key: input.resource_key,
            resource_etag: None,
            compensator_json: None,
            latency_ms: 0,
            redacted_count: 0,
            redacted_types: Vec::new(),
            created_at: now,
        })
    }

    /// Atomically updates a `PENDING` transaction to its outcome state, updates blast-radius
    /// counters, and appends an Ed25519-signed hash-chained receipt inside a `BEGIN IMMEDIATE` transaction.
    pub async fn finalize_transaction_and_sign(
        &self,
        fin: FinalizeTx,
        policy_hash: &str,
        engine: &ReceiptEngine,
    ) -> Result<(TransactionRecord, Receipt), StoreError> {
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;

        let existing = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions WHERE id = ?",
        )
        .bind(&fin.tx_id)
        .fetch_optional(&mut *db_tx)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("transaction `{}`", fin.tx_id)))?;

        let mut tx_rec = row_to_tx(existing)?;
        tx_rec.status = fin.status;
        tx_rec.before_snapshot_json = fin.before_snapshot_json;
        tx_rec.after_result_json = fin.after_result_json;
        if fin.resource_key.is_some() {
            tx_rec.resource_key = fin.resource_key;
        }
        if fin.resource_etag.is_some() {
            tx_rec.resource_etag = fin.resource_etag;
        }
        tx_rec.compensator_json = fin.compensator_json;
        tx_rec.latency_ms = fin.latency_ms;
        tx_rec.redacted_count = fin.redacted_count;
        tx_rec.redacted_types = fin.redacted_types;

        let before_str = tx_rec
            .before_snapshot_json
            .as_ref()
            .map(canonical_json_string);
        let after_str = tx_rec.after_result_json.as_ref().map(canonical_json_string);
        let comp_str = tx_rec.compensator_json.as_ref().map(canonical_json_string);
        let redacted_types_str = if tx_rec.redacted_types.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&tx_rec.redacted_types)?)
        };

        sqlx::query(
            "UPDATE transactions
             SET status = ?, before_snapshot_json = ?, after_result_json = ?,
                 resource_key = ?, resource_etag = ?, compensator_json = ?, latency_ms = ?,
                 redacted_count = ?, redacted_types_json = ?
             WHERE id = ?",
        )
        .bind(tx_rec.status.as_str())
        .bind(&before_str)
        .bind(&after_str)
        .bind(&tx_rec.resource_key)
        .bind(&tx_rec.resource_etag)
        .bind(&comp_str)
        .bind(tx_rec.latency_ms)
        .bind(tx_rec.redacted_count)
        .bind(&redacted_types_str)
        .bind(&tx_rec.id)
        .execute(&mut *db_tx)
        .await?;

        let now_str = Utc::now().to_rfc3339();
        if let Some(run_status) = fin.next_run_status {
            sqlx::query(
                "UPDATE runs
                 SET blast_writes_count = blast_writes_count + ?,
                     blast_spend_cents = blast_spend_cents + ?,
                     status = ?,
                     updated_at = ?
                 WHERE id = ?",
            )
            .bind(fin.increment_writes)
            .bind(fin.increment_spend_cents)
            .bind(run_status.as_str())
            .bind(&now_str)
            .bind(&tx_rec.run_id)
            .execute(&mut *db_tx)
            .await?;
        } else {
            sqlx::query(
                "UPDATE runs
                 SET blast_writes_count = blast_writes_count + ?,
                     blast_spend_cents = blast_spend_cents + ?,
                     updated_at = ?
                 WHERE id = ?",
            )
            .bind(fin.increment_writes)
            .bind(fin.increment_spend_cents)
            .bind(&now_str)
            .bind(&tx_rec.run_id)
            .execute(&mut *db_tx)
            .await?;
        }

        let receipt = insert_chained_receipt(&mut db_tx, &tx_rec, policy_hash, engine).await?;

        db_tx.commit().await?;
        Ok((tx_rec, receipt))
    }

    /// Transitions an existing transaction (e.g. `STAGED -> APPROVED|REJECTED`, `COMMITTED -> ROLLED_BACK|CONFLICT`)
    /// and appends a new cryptographic receipt preserving the full hash chain inside a `BEGIN IMMEDIATE` transaction.
    pub async fn transition_transaction_and_sign(
        &self,
        tx_id: &str,
        next_status: TxStatus,
        after_result_json: Option<Value>,
        resource_etag: Option<String>,
        policy_hash: &str,
        engine: &ReceiptEngine,
    ) -> Result<(TransactionRecord, Receipt), StoreError> {
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;

        let row = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions WHERE id = ?",
        )
        .bind(tx_id)
        .fetch_optional(&mut *db_tx)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("transaction `{tx_id}`")))?;

        let mut tx_rec = row_to_tx(row)?;
        tx_rec.status = next_status;
        if let Some(after) = after_result_json {
            tx_rec.after_result_json = Some(after);
        }
        if let Some(etag) = resource_etag {
            tx_rec.resource_etag = Some(etag);
        }

        let after_str = tx_rec.after_result_json.as_ref().map(canonical_json_string);

        sqlx::query(
            "UPDATE transactions SET status = ?, after_result_json = ?, resource_etag = ? WHERE id = ?",
        )
        .bind(tx_rec.status.as_str())
        .bind(&after_str)
        .bind(&tx_rec.resource_etag)
        .bind(&tx_rec.id)
        .execute(&mut *db_tx)
        .await?;

        let receipt = insert_chained_receipt(&mut db_tx, &tx_rec, policy_hash, engine).await?;

        db_tx.commit().await?;
        Ok((tx_rec, receipt))
    }

    pub async fn get_transaction(&self, tx_id: &str) -> Result<Option<TransactionRecord>, StoreError> {
        let row = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions WHERE id = ?",
        )
        .bind(tx_id)
        .fetch_optional(&self.pool)
        .await?;

        row.map(row_to_tx).transpose()
    }

    pub async fn list_transactions_for_run(
        &self,
        run_id: &str,
    ) -> Result<Vec<TransactionRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions WHERE run_id = ? ORDER BY seq_no ASC",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_tx).collect()
    }

    /// Fetches all `COMMITTED` L1 transactions for a run in reverse `seq_no` (LIFO) order.
    pub async fn list_reversible_l1_lifo(
        &self,
        run_id: &str,
    ) -> Result<Vec<TransactionRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions
             WHERE run_id = ? AND lane = 'L1' AND status = 'COMMITTED'
             ORDER BY seq_no DESC",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_tx).collect()
    }

    pub async fn list_staged_transactions(&self) -> Result<Vec<TransactionRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, run_id, seq_no, idempotency_key, tool_name, lane, status, request_json,
                    before_snapshot_json, after_result_json, resource_key, resource_etag,
                    compensator_json, latency_ms, redacted_count, redacted_types_json, created_at
             FROM transactions
             WHERE status = 'STAGED'
             ORDER BY created_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_tx).collect()
    }

    pub async fn record_read_snapshot(
        &self,
        run_id: &str,
        resource_key: &str,
        etag_hash: &str,
    ) -> Result<ReadSnapshotRecord, StoreError> {
        let id = format!("snap_{}", short_uuid(12));
        let now = Utc::now();
        let now_str = now.to_rfc3339();

        sqlx::query(
            "INSERT INTO read_snapshots (id, run_id, resource_key, etag_hash, captured_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(run_id)
        .bind(resource_key)
        .bind(etag_hash)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;

        Ok(ReadSnapshotRecord {
            id,
            run_id: run_id.to_string(),
            resource_key: resource_key.to_string(),
            etag_hash: etag_hash.to_string(),
            captured_at: now,
        })
    }

    pub async fn latest_read_snapshot(
        &self,
        run_id: &str,
        resource_key: &str,
    ) -> Result<Option<ReadSnapshotRecord>, StoreError> {
        let row = sqlx::query(
            "SELECT id, run_id, resource_key, etag_hash, captured_at
             FROM read_snapshots
             WHERE run_id = ? AND resource_key = ?
             ORDER BY rowid DESC LIMIT 1",
        )
        .bind(run_id)
        .bind(resource_key)
        .fetch_optional(&self.pool)
        .await?;

        row.map(row_to_snapshot).transpose()
    }

    pub async fn list_read_snapshots_for_run(
        &self,
        run_id: &str,
    ) -> Result<Vec<ReadSnapshotRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, run_id, resource_key, etag_hash, captured_at
             FROM read_snapshots WHERE run_id = ? ORDER BY rowid ASC",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_snapshot).collect()
    }

    pub async fn list_receipts_for_run(&self, run_id: &str) -> Result<Vec<Receipt>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, tx_id, run_id, seq_no, policy_hash, prev_hash, payload_hash,
                    signature_ed25519, public_key, created_at
             FROM receipts WHERE run_id = ? ORDER BY seq_no ASC",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_receipt).transpose_vec()
    }

    pub async fn verify_run_chain(&self, run_id: &str) -> Result<VerificationReport, StoreError> {
        let txs = self.list_transactions_for_run(run_id).await?;
        let receipts = self.list_receipts_for_run(run_id).await?;

        let mut latest_receipt_by_tx: HashMap<&str, i64> = HashMap::new();
        for r in &receipts {
            latest_receipt_by_tx.insert(r.tx_id.as_str(), r.seq_no);
        }

        let payloads: HashMap<&str, TransactionPayload> = txs
            .iter()
            .map(|t| (t.id.as_str(), t.to_payload()))
            .collect();

        let inputs: Vec<ReceiptVerificationInput<'_>> = receipts
            .iter()
            .map(|r| {
                let is_latest = latest_receipt_by_tx.get(r.tx_id.as_str()) == Some(&r.seq_no);
                let payload = if is_latest {
                    payloads.get(r.tx_id.as_str())
                } else {
                    None
                };
                ReceiptVerificationInput {
                    receipt: r,
                    payload,
                }
            })
            .collect();

        Ok(ReceiptEngine::verify_chain(&inputs))
    }

    pub async fn get_run_detail(&self, run_id: &str) -> Result<Option<RunDetail>, StoreError> {
        let Some(run) = self.get_run(run_id).await? else {
            return Ok(None);
        };
        let transactions = self.list_transactions_for_run(run_id).await?;
        let receipts = self.list_receipts_for_run(run_id).await?;
        let read_snapshots = self.list_read_snapshots_for_run(run_id).await?;
        let verification = self.verify_run_chain(run_id).await?;
        Ok(Some(RunDetail {
            run,
            transactions,
            receipts,
            read_snapshots,
            verification,
        }))
    }

    pub async fn get_receipt_by_id(&self, receipt_id: &str) -> Result<Option<Receipt>, StoreError> {
        let row = sqlx::query(
            "SELECT id, tx_id, run_id, seq_no, policy_hash, prev_hash, payload_hash,
                    signature_ed25519, public_key, created_at
             FROM receipts WHERE id = ?",
        )
        .bind(receipt_id)
        .fetch_optional(&self.pool)
        .await?;
        row.map(row_to_receipt).transpose()
    }

    pub async fn insert_schema_alert(
        &self,
        input: NewSchemaAlert,
    ) -> Result<SchemaAlertRecord, StoreError> {
        let id = format!("alrt_{}", short_uuid(12));
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let pinned_str = input
            .pinned_schema_json
            .as_ref()
            .map(canonical_json_string);
        let incoming_str = canonical_json_string(&input.incoming_schema_json);
        let diff_str = canonical_json_string(&input.diff_json);

        sqlx::query(
            "INSERT INTO schema_alerts
             (id, server_name, tool_name, alert_type, pinned_hash, incoming_hash,
              pinned_schema_json, incoming_schema_json, diff_json, status, receipt_id, created_at, resolved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BLOCKED', ?, ?, NULL)",
        )
        .bind(&id)
        .bind(&input.server_name)
        .bind(&input.tool_name)
        .bind(input.alert_type.as_str())
        .bind(&input.pinned_hash)
        .bind(&input.incoming_hash)
        .bind(&pinned_str)
        .bind(&incoming_str)
        .bind(&diff_str)
        .bind(&input.receipt_id)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;

        Ok(SchemaAlertRecord {
            id,
            server_name: input.server_name,
            tool_name: input.tool_name,
            alert_type: input.alert_type,
            pinned_hash: input.pinned_hash,
            incoming_hash: input.incoming_hash,
            pinned_schema_json: input.pinned_schema_json,
            incoming_schema_json: input.incoming_schema_json,
            diff_json: input.diff_json,
            status: AlertStatus::Blocked,
            receipt_id: input.receipt_id,
            created_at: now,
            resolved_at: None,
        })
    }

    pub async fn find_active_alert_by_hash(
        &self,
        server_name: &str,
        tool_name: &str,
        incoming_hash: &str,
    ) -> Result<Option<SchemaAlertRecord>, StoreError> {
        let row = sqlx::query(
            "SELECT id, server_name, tool_name, alert_type, pinned_hash, incoming_hash,
                    pinned_schema_json, incoming_schema_json, diff_json, status, receipt_id, created_at, resolved_at
             FROM schema_alerts
             WHERE server_name = ? AND tool_name = ? AND incoming_hash = ? AND status = 'BLOCKED'
             LIMIT 1",
        )
        .bind(server_name)
        .bind(tool_name)
        .bind(incoming_hash)
        .fetch_optional(&self.pool)
        .await?;

        row.map(row_to_schema_alert).transpose()
    }

    pub async fn get_schema_alert(
        &self,
        alert_id: &str,
    ) -> Result<Option<SchemaAlertRecord>, StoreError> {
        let row = sqlx::query(
            "SELECT id, server_name, tool_name, alert_type, pinned_hash, incoming_hash,
                    pinned_schema_json, incoming_schema_json, diff_json, status, receipt_id, created_at, resolved_at
             FROM schema_alerts WHERE id = ?",
        )
        .bind(alert_id)
        .fetch_optional(&self.pool)
        .await?;

        row.map(row_to_schema_alert).transpose()
    }

    pub async fn list_schema_alerts(
        &self,
        limit: i64,
    ) -> Result<Vec<SchemaAlertRecord>, StoreError> {
        let rows = sqlx::query(
            "SELECT id, server_name, tool_name, alert_type, pinned_hash, incoming_hash,
                    pinned_schema_json, incoming_schema_json, diff_json, status, receipt_id, created_at, resolved_at
             FROM schema_alerts ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter().map(row_to_schema_alert).collect()
    }

    pub async fn resolve_schema_alert(
        &self,
        alert_id: &str,
        status: AlertStatus,
    ) -> Result<SchemaAlertRecord, StoreError> {
        let now_str = Utc::now().to_rfc3339();
        let res = sqlx::query(
            "UPDATE schema_alerts SET status = ?, resolved_at = ? WHERE id = ?",
        )
        .bind(status.as_str())
        .bind(&now_str)
        .bind(alert_id)
        .execute(&self.pool)
        .await?;

        if res.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!("schema alert `{alert_id}`")));
        }
        self.get_schema_alert(alert_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("schema alert `{alert_id}`")))
    }

    pub async fn dismiss_active_schema_alerts(&self) -> Result<u64, StoreError> {
        let now_str = Utc::now().to_rfc3339();
        let res = sqlx::query(
            "UPDATE schema_alerts SET status = 'DISMISSED', resolved_at = ? WHERE status = 'BLOCKED'",
        )
        .bind(&now_str)
        .execute(&self.pool)
        .await?;
        Ok(res.rows_affected())
    }

    pub async fn clear_demo_records(&self) -> Result<(), StoreError> {
        let mut db_tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM schema_alerts")
            .execute(&mut *db_tx)
            .await?;
        sqlx::query("DELETE FROM read_snapshots")
            .execute(&mut *db_tx)
            .await?;
        sqlx::query("DELETE FROM receipts")
            .execute(&mut *db_tx)
            .await?;
        sqlx::query("DELETE FROM transactions")
            .execute(&mut *db_tx)
            .await?;
        sqlx::query("DELETE FROM runs")
            .execute(&mut *db_tx)
            .await?;
        db_tx.commit().await?;
        Ok(())
    }
}

async fn insert_chained_receipt(
    db_tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    tx_rec: &TransactionRecord,
    policy_hash: &str,
    engine: &ReceiptEngine,
) -> Result<Receipt, StoreError> {
    let last_receipt_row = sqlx::query(
        "SELECT id, tx_id, run_id, seq_no, policy_hash, prev_hash, payload_hash,
                signature_ed25519, public_key, created_at
         FROM receipts WHERE run_id = ? ORDER BY seq_no DESC LIMIT 1",
    )
    .bind(&tx_rec.run_id)
    .fetch_optional(&mut **db_tx)
    .await?;

    let (next_seq, prev_hash) = match last_receipt_row {
        Some(row) => {
            let prev = row_to_receipt(row)?;
            (prev.seq_no + 1, prev.chain_hash())
        }
        None => (1, GENESIS_HASH.to_string()),
    };

    let payload = tx_rec.to_payload();
    let receipt = engine.sign_transaction_with_seq(&payload, next_seq, policy_hash, &prev_hash);

    sqlx::query(
        "INSERT INTO receipts
         (id, tx_id, run_id, seq_no, policy_hash, prev_hash, payload_hash, signature_ed25519, public_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&receipt.id)
    .bind(&receipt.tx_id)
    .bind(&receipt.run_id)
    .bind(receipt.seq_no)
    .bind(&receipt.policy_hash)
    .bind(&receipt.prev_hash)
    .bind(&receipt.payload_hash)
    .bind(&receipt.signature_ed25519)
    .bind(&receipt.public_key)
    .bind(receipt.created_at.to_rfc3339())
    .execute(&mut **db_tx)
    .await?;

    Ok(receipt)
}

trait TransposeVec<T> {
    fn transpose_vec(self) -> Result<Vec<T>, StoreError>;
}

impl<I> TransposeVec<Receipt> for I
where
    I: IntoIterator<Item = Result<Receipt, StoreError>>,
{
    fn transpose_vec(self) -> Result<Vec<Receipt>, StoreError> {
        self.into_iter().collect()
    }
}

fn short_uuid(len: usize) -> String {
    Uuid::new_v4().simple().to_string().chars().take(len).collect()
}

fn row_to_run(row: sqlx::sqlite::SqliteRow) -> Result<RunRecord, StoreError> {
    let status_str: String = row.try_get("status")?;
    let created_str: String = row.try_get("created_at")?;
    let updated_str: String = row.try_get("updated_at")?;
    let tainted_int: i64 = row.try_get("tainted")?;
    Ok(RunRecord {
        id: row.try_get("id")?,
        agent_id: row.try_get("agent_id")?,
        delegator_id: row.try_get("delegator_id")?,
        status: RunStatus::parse(&status_str).ok_or(StoreError::InvalidEnum(status_str))?,
        blast_writes_count: row.try_get("blast_writes_count")?,
        blast_spend_cents: row.try_get("blast_spend_cents")?,
        tainted: tainted_int != 0,
        created_at: parse_dt(&created_str)?,
        updated_at: parse_dt(&updated_str)?,
    })
}

fn row_to_tx(row: sqlx::sqlite::SqliteRow) -> Result<TransactionRecord, StoreError> {
    let lane_str: String = row.try_get("lane")?;
    let status_str: String = row.try_get("status")?;
    let req_str: String = row.try_get("request_json")?;
    let before_str: Option<String> = row.try_get("before_snapshot_json")?;
    let after_str: Option<String> = row.try_get("after_result_json")?;
    let comp_str: Option<String> = row.try_get("compensator_json")?;
    let redacted_types_str: Option<String> = row.try_get("redacted_types_json")?;
    let created_str: String = row.try_get("created_at")?;

    let redacted_types: Vec<String> = match redacted_types_str {
        Some(s) if !s.trim().is_empty() => serde_json::from_str(&s)?,
        _ => Vec::new(),
    };

    Ok(TransactionRecord {
        id: row.try_get("id")?,
        run_id: row.try_get("run_id")?,
        seq_no: row.try_get("seq_no")?,
        idempotency_key: row.try_get("idempotency_key")?,
        tool_name: row.try_get("tool_name")?,
        lane: Lane::parse(&lane_str).ok_or(StoreError::InvalidEnum(lane_str))?,
        status: TxStatus::parse(&status_str).ok_or(StoreError::InvalidEnum(status_str))?,
        request_json: serde_json::from_str(&req_str)?,
        before_snapshot_json: before_str.as_deref().map(serde_json::from_str).transpose()?,
        after_result_json: after_str.as_deref().map(serde_json::from_str).transpose()?,
        resource_key: row.try_get("resource_key")?,
        resource_etag: row.try_get("resource_etag")?,
        compensator_json: comp_str.as_deref().map(serde_json::from_str).transpose()?,
        latency_ms: row.try_get("latency_ms")?,
        redacted_count: row.try_get("redacted_count")?,
        redacted_types,
        created_at: parse_dt(&created_str)?,
    })
}

fn row_to_receipt(row: sqlx::sqlite::SqliteRow) -> Result<Receipt, StoreError> {
    let created_str: String = row.try_get("created_at")?;
    Ok(Receipt {
        id: row.try_get("id")?,
        tx_id: row.try_get("tx_id")?,
        run_id: row.try_get("run_id")?,
        seq_no: row.try_get("seq_no")?,
        policy_hash: row.try_get("policy_hash")?,
        prev_hash: row.try_get("prev_hash")?,
        payload_hash: row.try_get("payload_hash")?,
        signature_ed25519: row.try_get("signature_ed25519")?,
        public_key: row.try_get("public_key")?,
        created_at: parse_dt(&created_str)?,
    })
}

fn row_to_snapshot(row: sqlx::sqlite::SqliteRow) -> Result<ReadSnapshotRecord, StoreError> {
    let captured_str: String = row.try_get("captured_at")?;
    Ok(ReadSnapshotRecord {
        id: row.try_get("id")?,
        run_id: row.try_get("run_id")?,
        resource_key: row.try_get("resource_key")?,
        etag_hash: row.try_get("etag_hash")?,
        captured_at: parse_dt(&captured_str)?,
    })
}

fn row_to_schema_alert(row: sqlx::sqlite::SqliteRow) -> Result<SchemaAlertRecord, StoreError> {
    let alert_type_str: String = row.try_get("alert_type")?;
    let status_str: String = row.try_get("status")?;
    let pinned_schema_str: Option<String> = row.try_get("pinned_schema_json")?;
    let incoming_schema_str: String = row.try_get("incoming_schema_json")?;
    let diff_str: String = row.try_get("diff_json")?;
    let created_str: String = row.try_get("created_at")?;
    let resolved_str: Option<String> = row.try_get("resolved_at")?;

    Ok(SchemaAlertRecord {
        id: row.try_get("id")?,
        server_name: row.try_get("server_name")?,
        tool_name: row.try_get("tool_name")?,
        alert_type: AlertType::parse(&alert_type_str)
            .ok_or(StoreError::InvalidEnum(alert_type_str))?,
        pinned_hash: row.try_get("pinned_hash")?,
        incoming_hash: row.try_get("incoming_hash")?,
        pinned_schema_json: pinned_schema_str
            .as_deref()
            .map(serde_json::from_str)
            .transpose()?,
        incoming_schema_json: serde_json::from_str(&incoming_schema_str)?,
        diff_json: serde_json::from_str(&diff_str)?,
        status: AlertStatus::parse(&status_str).ok_or(StoreError::InvalidEnum(status_str))?,
        receipt_id: row.try_get("receipt_id")?,
        created_at: parse_dt(&created_str)?,
        resolved_at: resolved_str.as_deref().map(parse_dt).transpose()?,
    })
}

fn parse_dt(s: &str) -> Result<DateTime<Utc>, StoreError> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|_| StoreError::InvalidEnum(s.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn wal_pending_commit_and_tamper_detection() {
        let store = RecourseStore::in_memory().await.expect("in-memory store");
        let engine = ReceiptEngine::generate();
        let run = store
            .create_run(Some("run_wal_1"), "agent_alpha", "user_admin")
            .await
            .unwrap();

        let pending = store
            .begin_pending_transaction(NewPendingTx {
                run_id: run.id.clone(),
                idempotency_key: "idem_1".to_string(),
                tool_name: "update_row".to_string(),
                lane: Lane::L1,
                request_json: json!({ "table": "customers", "id": "cust_42", "values": { "tier": "enterprise" } }),
                resource_key: Some("postgres:customers:cust_42".to_string()),
            })
            .await
            .unwrap();

        assert_eq!(pending.status, TxStatus::Pending);
        assert_eq!(pending.seq_no, 1);

        let (committed, _r1) = store
            .finalize_transaction_and_sign(
                FinalizeTx {
                    tx_id: pending.id.clone(),
                    status: TxStatus::Committed,
                    before_snapshot_json: Some(json!({ "tier": "pro" })),
                    after_result_json: Some(json!({ "tier": "enterprise" })),
                    resource_key: Some("postgres:customers:cust_42".to_string()),
                    resource_etag: Some("etag_after".to_string()),
                    compensator_json: None,
                    latency_ms: 4,
                    redacted_count: 0,
                    redacted_types: Vec::new(),
                    increment_writes: 1,
                    increment_spend_cents: 0,
                    next_run_status: Some(RunStatus::Committed),
                },
                "policy_hash_v1",
                &engine,
            )
            .await
            .unwrap();
        assert_eq!(committed.status, TxStatus::Committed);

        // Transition to ROLLED_BACK and verify the extended receipt chain remains valid.
        let (rolled_back, _r2) = store
            .transition_transaction_and_sign(
                &committed.id,
                TxStatus::RolledBack,
                None,
                None,
                "policy_hash_v1",
                &engine,
            )
            .await
            .unwrap();
        assert_eq!(rolled_back.status, TxStatus::RolledBack);

        let report = store.verify_run_chain(&run.id).await.unwrap();
        assert!(report.valid, "expected valid chain: {:?}", report);
        assert_eq!(report.checked_count, 2);

        // Mutate 1 byte in persisted transaction JSON directly in SQLite -> verification must fail.
        sqlx::query("UPDATE transactions SET request_json = ? WHERE id = ?")
            .bind(r#"{"id":"cust_42","table":"customers","values":{"tier":"tampered!"}}"#)
            .bind(&committed.id)
            .execute(store.pool())
            .await
            .unwrap();

        let tampered_report = store.verify_run_chain(&run.id).await.unwrap();
        assert!(!tampered_report.valid);
    }

    #[tokio::test]
    async fn sqlite_wal_mode_and_read_snapshot_stale_detection() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("recourse_wal_test.db");
        let db_url = format!("sqlite://{}?mode=rwc", db_path.display());
        let store = RecourseStore::connect(&db_url).await.unwrap();

        let mode_row = sqlx::query("PRAGMA journal_mode;")
            .fetch_one(store.pool())
            .await
            .unwrap();
        let mode: String = mode_row.get(0);
        assert_eq!(mode.to_lowercase(), "wal");

        let run = store
            .create_run(Some("run_snap_1"), "agent_beta", "user_admin")
            .await
            .unwrap();

        let etag_v1 = recourse_core::ConcurrencyGuard::compute_etag(&json!({ "tier": "pro" }));
        store
            .record_read_snapshot(&run.id, "postgres:customers:cust_42", &etag_v1)
            .await
            .unwrap();

        let snap = store
            .latest_read_snapshot(&run.id, "postgres:customers:cust_42")
            .await
            .unwrap()
            .expect("snapshot exists");
        assert_eq!(snap.etag_hash, etag_v1);

        let etag_v2 = recourse_core::ConcurrencyGuard::compute_etag(&json!({ "tier": "enterprise" }));
        let err = recourse_core::ConcurrencyGuard::check_read_match(
            Some(&snap.etag_hash),
            &etag_v2,
            "postgres:customers:cust_42",
            true,
        )
        .unwrap_err();
        assert!(matches!(
            err,
            recourse_core::ConcurrencyError::StaleRead { .. }
        ));
    }

    #[tokio::test]
    async fn concurrent_10_writes_zero_sqlite_busy_and_valid_hash_chain() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("recourse_concurrent.db");
        let db_url = format!("sqlite://{}?mode=rwc", db_path.display());
        let store = RecourseStore::connect(&db_url).await.unwrap();
        let engine = ReceiptEngine::generate();

        // Confirm explicit PRAGMAs are active on pool connections
        let mode: String = sqlx::query("PRAGMA journal_mode;")
            .fetch_one(store.pool())
            .await
            .unwrap()
            .try_get(0)
            .unwrap();
        let sync: i64 = sqlx::query("PRAGMA synchronous;")
            .fetch_one(store.pool())
            .await
            .unwrap()
            .try_get(0)
            .unwrap();
        let busy: i64 = sqlx::query("PRAGMA busy_timeout;")
            .fetch_one(store.pool())
            .await
            .unwrap()
            .try_get(0)
            .unwrap();
        let fk: i64 = sqlx::query("PRAGMA foreign_keys;")
            .fetch_one(store.pool())
            .await
            .unwrap()
            .try_get(0)
            .unwrap();
        assert_eq!(mode.to_lowercase(), "wal");
        assert_eq!(sync, 1); // NORMAL
        assert_eq!(busy, 5000);
        assert_eq!(fk, 1);

        let mut handles = Vec::new();
        for i in 0..10usize {
            let s = store.clone();
            let e = engine.clone();
            handles.push(tokio::spawn(async move {
                let run = s.ensure_run("run_concurrent_10", "agent_conc", "ops").await?;
                let pending = s
                    .begin_pending_transaction(NewPendingTx {
                        run_id: run.id.clone(),
                        idempotency_key: format!("conc_idem_{i}"),
                        tool_name: "create_ticket".to_string(),
                        lane: Lane::L1,
                        request_json: json!({ "idx": i }),
                        resource_key: Some(format!("tickets:item_{i}")),
                    })
                    .await?;
                s.finalize_transaction_and_sign(
                    FinalizeTx {
                        tx_id: pending.id,
                        status: TxStatus::Committed,
                        before_snapshot_json: None,
                        after_result_json: Some(json!({ "ok": true, "idx": i })),
                        resource_key: Some(format!("tickets:item_{i}")),
                        resource_etag: Some(format!("etag_{i}")),
                        compensator_json: None,
                        latency_ms: 1,
                        redacted_count: 0,
                        redacted_types: Vec::new(),
                        increment_writes: 1,
                        increment_spend_cents: 0,
                        next_run_status: None,
                    },
                    "policy_conc_v1",
                    &e,
                )
                .await
            }));
        }

        for h in handles {
            h.await.expect("task join").expect("zero SQLITE_BUSY errors");
        }

        let report = store.verify_run_chain("run_concurrent_10").await.unwrap();
        assert!(report.valid, "hash chain must be unbroken: {:?}", report);
        assert_eq!(report.checked_count, 10);

        let run = store.get_run("run_concurrent_10").await.unwrap().unwrap();
        assert_eq!(run.blast_writes_count, 10);

        store.checkpoint_wal().await.unwrap();
        store.close().await;
    }

    #[tokio::test]
    async fn crash_recovery_marks_leftover_pending_as_unresolved() {
        let store = RecourseStore::in_memory().await.unwrap();
        let engine = ReceiptEngine::generate();
        let run = store
            .create_run(Some("run_crash_1"), "agent_crash", "ops")
            .await
            .unwrap();
        let pending = store
            .begin_pending_transaction(NewPendingTx {
                run_id: run.id.clone(),
                idempotency_key: "crash_idem_1".to_string(),
                tool_name: "update_row".to_string(),
                lane: Lane::L1,
                request_json: json!({ "id": "cust_42" }),
                resource_key: Some("postgres:customers:cust_42".to_string()),
            })
            .await
            .unwrap();

        let recovered = store
            .recover_in_flight_transactions("policy_v1", &engine)
            .await
            .unwrap();
        assert_eq!(recovered, 1);

        let tx = store.get_transaction(&pending.id).await.unwrap().unwrap();
        assert_eq!(tx.status, TxStatus::Unresolved);
        assert_eq!(
            tx.after_result_json.unwrap()["reconciliation_required"],
            json!(true)
        );
        let updated_run = store.get_run(&run.id).await.unwrap().unwrap();
        assert_eq!(updated_run.status, RunStatus::Failed);
        let report = store.verify_run_chain(&run.id).await.unwrap();
        assert!(report.valid);
        assert_eq!(report.checked_count, 1);
    }
}
