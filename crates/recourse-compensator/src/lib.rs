use async_trait::async_trait;
use recourse_core::{
    CompensatorSpec, ConcurrencyError, ConcurrencyGuard, Lane, LaneClassifier, LaneDecision,
    Receipt, ReceiptEngine, RunStatus, TxStatus, extract_json_path, scrub_response_value,
};
use recourse_store::{RecourseStore, StoreError, TransactionRecord};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use tracing::{info, warn};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Error)]
pub enum CompensatorError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("transaction `{0}` is not in STAGED state")]
    NotStaged(String),
    #[error("missing compensator specification for transaction `{0}`")]
    MissingCompensator(String),
    #[error("blast-radius cap exceeded on approval: {0}")]
    BlastRadiusExceeded(String),
    #[error("upstream dispatch failed: {0}")]
    Upstream(#[from] UpstreamDispatchError),
}

#[derive(Debug, Error, Clone)]
pub enum UpstreamDispatchError {
    #[error("upstream request timed out: {0}")]
    Timeout(String),
    #[error("upstream transport error: {0}")]
    Transport(String),
    #[error("upstream tool rejected call: {0}")]
    Rejected(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamCallResult {
    pub body: Value,
    pub etag: Option<String>,
}

/// Transport abstraction for calling MCP upstream tools during execution, snapshots,
/// LIFO compensation, and L2 staging approval.
#[async_trait]
pub trait UpstreamDispatcher: Send + Sync {
    async fn call_tool(
        &self,
        upstream: &str,
        tool: &str,
        args: &Value,
        idempotency_key: &str,
    ) -> Result<UpstreamCallResult, UpstreamDispatchError>;

    async fn fetch_snapshot(
        &self,
        upstream: &str,
        snapshot_tool: &str,
        snapshot_args: &Value,
    ) -> Result<UpstreamCallResult, UpstreamDispatchError>;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictDetail {
    pub tx_id: String,
    pub seq_no: i64,
    pub tool_name: String,
    pub resource_key: String,
    pub expected_etag: String,
    pub actual_etag: String,
    pub expected_state: Option<Value>,
    pub live_state: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackStepResult {
    pub tx_id: String,
    pub seq_no: i64,
    pub tool_name: String,
    pub undo_tool: String,
    pub status: TxStatus,
    pub receipt_id: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackReport {
    pub run_id: String,
    pub status: RunStatus,
    pub steps: Vec<RollbackStepResult>,
    pub rejected_staged_count: usize,
    pub conflict: Option<ConflictDetail>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StagingDecisionResult {
    pub transaction: TransactionRecord,
    pub receipt: Receipt,
    pub run_status: RunStatus,
}

/// Plans exact reverse SQL statements for SQLite/Postgres row-level mutations.
pub struct SqlSnapshotPlanner;

impl SqlSnapshotPlanner {
    /// Generates a reverse SQL statement + bind representation from a before-row snapshot.
    pub fn build_reverse_sql(table: &str, id: &str, before_row: &Value) -> Option<String> {
        let obj = before_row.as_object()?;
        if obj.is_empty() {
            return None;
        }
        let mut keys: Vec<&String> = obj.keys().filter(|k| k.as_str() != "id").collect();
        keys.sort();
        if keys.is_empty() {
            return None;
        }
        let assignments: Vec<String> = keys
            .into_iter()
            .filter_map(|k| obj.get(k).map(|v| format!("{k} = {}", sql_literal(v))))
            .collect();
        Some(format!(
            "UPDATE {table} SET {} WHERE id = {};",
            assignments.join(", "),
            sql_literal(&Value::String(id.to_string()))
        ))
    }
}

fn sql_literal(val: &Value) -> String {
    match val {
        Value::Null => "NULL".to_string(),
        Value::Bool(b) => if *b { "1" } else { "0" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        other => format!("'{}'", other.to_string().replace('\'', "''")),
    }
}

#[derive(Clone)]
pub struct CompensatorEngine {
    store: RecourseStore,
    classifier: LaneClassifier,
    receipt_engine: ReceiptEngine,
}

impl CompensatorEngine {
    pub fn new(
        store: RecourseStore,
        classifier: LaneClassifier,
        receipt_engine: ReceiptEngine,
    ) -> Self {
        Self {
            store,
            classifier,
            receipt_engine,
        }
    }

    pub fn policy_hash(&self) -> &str {
        self.classifier.policy_hash()
    }

    /// Executes LIFO rollback for all `COMMITTED` L1 transactions in `run_id`.
    /// Runs a live ETag conflict check before undoing each step unless `force` is true.
    pub async fn rollback_run(
        &self,
        run_id: &str,
        dispatcher: &dyn UpstreamDispatcher,
        force: bool,
    ) -> Result<RollbackReport, CompensatorError> {
        let _run = self
            .store
            .get_run(run_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("run `{run_id}`")))?;

        let reversible = self.store.list_reversible_l1_lifo(run_id).await?;
        let mut steps = Vec::with_capacity(reversible.len());

        for tx in reversible {
            let spec = self.resolve_compensator_spec(&tx)?;
            let resource_key = tx
                .resource_key
                .clone()
                .unwrap_or_else(|| format!("{}:{}", spec.upstream, tx.id));

            // 1. Live conflict check against after_etag before mutating external state.
            if !force
                && let (Some(snapshot_tool), Some(snapshot_args), Some(expected_etag)) = (
                    spec.snapshot_tool.as_deref(),
                    spec.snapshot_args.as_ref(),
                    tx.resource_etag.as_deref(),
                )
            {
                match dispatcher
                    .fetch_snapshot(&spec.upstream, snapshot_tool, snapshot_args)
                    .await
                {
                    Ok(live_snap) => {
                        let actual_etag = live_snap
                            .etag
                            .clone()
                            .unwrap_or_else(|| ConcurrencyGuard::compute_etag(&live_snap.body));

                        if let Err(ConcurrencyError::RollbackConflict {
                            expected_etag,
                            actual_etag,
                            resource_key,
                        }) = ConcurrencyGuard::check_rollback_precondition(
                            Some(expected_etag),
                            &actual_etag,
                            &resource_key,
                        ) {
                            warn!(
                                run_id = %run_id,
                                tx_id = %tx.id,
                                resource = %resource_key,
                                "rollback halted: external modification conflict detected"
                            );
                            let conflict_payload = json!({
                                "conflict": true,
                                "resource_key": resource_key,
                                "expected_etag": expected_etag,
                                "actual_etag": actual_etag,
                                "expected_state": tx.after_result_json,
                                "live_state": live_snap.body,
                            });
                            let (_updated_tx, rcpt) = self
                                .store
                                .transition_transaction_and_sign(
                                    &tx.id,
                                    TxStatus::Conflict,
                                    Some(conflict_payload),
                                    Some(actual_etag.clone()),
                                    self.policy_hash(),
                                    &self.receipt_engine,
                                )
                                .await?;
                            self.store
                                .update_run_status(run_id, RunStatus::Conflict)
                                .await?;

                            steps.push(RollbackStepResult {
                                tx_id: tx.id.clone(),
                                seq_no: tx.seq_no,
                                tool_name: tx.tool_name.clone(),
                                undo_tool: spec.undo_tool.clone(),
                                status: TxStatus::Conflict,
                                receipt_id: rcpt.id,
                                error: Some(format!(
                                    "resource `{resource_key}` modified externally since tx {}",
                                    tx.seq_no
                                )),
                            });

                            return Ok(RollbackReport {
                                run_id: run_id.to_string(),
                                status: RunStatus::Conflict,
                                steps,
                                rejected_staged_count: 0,
                                conflict: Some(ConflictDetail {
                                    tx_id: tx.id,
                                    seq_no: tx.seq_no,
                                    tool_name: tx.tool_name,
                                    resource_key,
                                    expected_etag,
                                    actual_etag,
                                    expected_state: tx.after_result_json,
                                    live_state: live_snap.body,
                                }),
                            });
                        }
                    }
                    Err(
                        UpstreamDispatchError::Timeout(msg)
                        | UpstreamDispatchError::Transport(msg),
                    ) => {
                        return self
                            .mark_unresolved_during_rollback(run_id, &tx, &spec, &msg, steps)
                            .await;
                    }
                    Err(err) => return Err(CompensatorError::Upstream(err)),
                }
            }

            // 2. Execute paired compensating undo tool.
            let undo_idem = format!("undo:{}:{}", run_id, tx.id);
            match dispatcher
                .call_tool(&spec.upstream, &spec.undo_tool, &spec.undo_args, &undo_idem)
                .await
            {
                Ok(undo_res) => {
                    let next_etag = undo_res
                        .etag
                        .unwrap_or_else(|| ConcurrencyGuard::compute_etag(&undo_res.body));
                    let mut preserved_after = match tx.after_result_json.clone() {
                        Some(Value::Object(map)) => map,
                        _ => serde_json::Map::new(),
                    };
                    preserved_after.insert(
                        "rollback".to_string(),
                        json!({
                            "rolled_back": true,
                            "undo_tool": spec.undo_tool,
                            "undo_result": undo_res.body,
                        }),
                    );
                    let (_updated_tx, rcpt) = self
                        .store
                        .transition_transaction_and_sign(
                            &tx.id,
                            TxStatus::RolledBack,
                            Some(Value::Object(preserved_after)),
                            Some(next_etag),
                            self.policy_hash(),
                            &self.receipt_engine,
                        )
                        .await?;
                    info!(
                        run_id = %run_id,
                        tx_id = %tx.id,
                        seq_no = tx.seq_no,
                        undo_tool = %spec.undo_tool,
                        "LIFO rollback step completed"
                    );
                    steps.push(RollbackStepResult {
                        tx_id: tx.id,
                        seq_no: tx.seq_no,
                        tool_name: tx.tool_name,
                        undo_tool: spec.undo_tool,
                        status: TxStatus::RolledBack,
                        receipt_id: rcpt.id,
                        error: None,
                    });
                }
                Err(
                    UpstreamDispatchError::Timeout(msg) | UpstreamDispatchError::Transport(msg),
                ) => {
                    return self
                        .mark_unresolved_during_rollback(run_id, &tx, &spec, &msg, steps)
                        .await;
                }
                Err(err) => return Err(CompensatorError::Upstream(err)),
            }
        }

        // Reject any pending STAGED L2 transactions in this run so they cannot execute post-rollback.
        let mut rejected_staged_count = 0usize;
        let all_txs = self.store.list_transactions_for_run(run_id).await?;
        for tx in all_txs {
            if tx.status == TxStatus::Staged {
                self.store
                    .transition_transaction_and_sign(
                        &tx.id,
                        TxStatus::Rejected,
                        Some(json!({
                            "rejected": true,
                            "reason": "Run rolled back before human approval",
                        })),
                        None,
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                rejected_staged_count += 1;
            }
        }

        self.store
            .update_run_status(run_id, RunStatus::RolledBack)
            .await?;

        Ok(RollbackReport {
            run_id: run_id.to_string(),
            status: RunStatus::RolledBack,
            steps,
            rejected_staged_count,
            conflict: None,
        })
    }

    async fn mark_unresolved_during_rollback(
        &self,
        run_id: &str,
        tx: &TransactionRecord,
        spec: &CompensatorSpec,
        msg: &str,
        mut steps: Vec<RollbackStepResult>,
    ) -> Result<RollbackReport, CompensatorError> {
        let (_updated_tx, rcpt) = self
            .store
            .transition_transaction_and_sign(
                &tx.id,
                TxStatus::Unresolved,
                Some(json!({
                    "reconciliation_required": true,
                    "phase": "rollback",
                    "error": msg,
                    "undo_tool": spec.undo_tool,
                })),
                None,
                self.policy_hash(),
                &self.receipt_engine,
            )
            .await?;
        self.store
            .update_run_status(run_id, RunStatus::Failed)
            .await?;
        steps.push(RollbackStepResult {
            tx_id: tx.id.clone(),
            seq_no: tx.seq_no,
            tool_name: tx.tool_name.clone(),
            undo_tool: spec.undo_tool.clone(),
            status: TxStatus::Unresolved,
            receipt_id: rcpt.id,
            error: Some(msg.to_string()),
        });
        Ok(RollbackReport {
            run_id: run_id.to_string(),
            status: RunStatus::Failed,
            steps,
            rejected_staged_count: 0,
            conflict: None,
        })
    }

    /// Approves a staged L2 transaction, re-validates blast-radius limits, executes upstream,
    /// and transitions to `APPROVED` (or `UNRESOLVED` on upstream timeout).
    pub async fn approve_staged(
        &self,
        tx_id: &str,
        dispatcher: &dyn UpstreamDispatcher,
    ) -> Result<StagingDecisionResult, CompensatorError> {
        let tx = self
            .store
            .get_transaction(tx_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("transaction `{tx_id}`")))?;

        if tx.status != TxStatus::Staged || tx.lane != Lane::L2 {
            return Err(CompensatorError::NotStaged(tx_id.to_string()));
        }

        let run = self
            .store
            .get_run(&tx.run_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("run `{}`", tx.run_id)))?;

        let decision = self.classifier.classify_with_taint(
            &tx.tool_name,
            &tx.request_json,
            run.blast_writes_count.max(0) as u64,
            run.blast_spend_cents.max(0) as u64,
            0,
            run.tainted,
        );

        let (upstream, spend_cents) = match decision {
            LaneDecision::StageL2 {
                upstream,
                spend_cents,
                ..
            } => (upstream, spend_cents),
            LaneDecision::BlockL3 { reason, .. } => {
                return Err(CompensatorError::BlastRadiusExceeded(reason));
            }
            _ => return Err(CompensatorError::NotStaged(tx_id.to_string())),
        };

        match dispatcher
            .call_tool(&upstream, &tx.tool_name, &tx.request_json, &tx.idempotency_key)
            .await
        {
            Ok(res) => {
                let etag = res
                    .etag
                    .clone()
                    .unwrap_or_else(|| ConcurrencyGuard::compute_etag(&res.body));
                let sec = &self.classifier.config().security;
                let (scrubbed_body, _dlp) = scrub_response_value(
                    &res.body,
                    sec.enable_dlp_redaction,
                    sec.max_response_bytes,
                );
                let (updated_tx, receipt) = self
                    .store
                    .transition_transaction_and_sign(
                        &tx.id,
                        TxStatus::Approved,
                        Some(scrubbed_body),
                        Some(etag),
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;

                self.store
                    .add_run_blast_usage(&tx.run_id, 1, spend_cents as i64)
                    .await?;
                let remaining_staged = self.store.count_staged_for_run(&tx.run_id).await?;
                let run_status = if remaining_staged == 0 {
                    RunStatus::Committed
                } else {
                    RunStatus::Staged
                };
                self.store
                    .update_run_status(&tx.run_id, run_status)
                    .await?;

                Ok(StagingDecisionResult {
                    transaction: updated_tx,
                    receipt,
                    run_status,
                })
            }
            Err(UpstreamDispatchError::Timeout(msg) | UpstreamDispatchError::Transport(msg)) => {
                let (updated_tx, receipt) = self
                    .store
                    .transition_transaction_and_sign(
                        &tx.id,
                        TxStatus::Unresolved,
                        Some(json!({
                            "reconciliation_required": true,
                            "idempotency_key": tx.idempotency_key,
                            "error": msg,
                        })),
                        None,
                        self.policy_hash(),
                        &self.receipt_engine,
                    )
                    .await?;
                self.store
                    .update_run_status(&tx.run_id, RunStatus::Failed)
                    .await?;
                Ok(StagingDecisionResult {
                    transaction: updated_tx,
                    receipt,
                    run_status: RunStatus::Failed,
                })
            }
            Err(err) => Err(CompensatorError::Upstream(err)),
        }
    }

    /// Rejects a staged L2 transaction with zero upstream side effects.
    pub async fn reject_staged(
        &self,
        tx_id: &str,
        reason: Option<&str>,
    ) -> Result<StagingDecisionResult, CompensatorError> {
        let tx = self
            .store
            .get_transaction(tx_id)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("transaction `{tx_id}`")))?;

        if tx.status != TxStatus::Staged || tx.lane != Lane::L2 {
            return Err(CompensatorError::NotStaged(tx_id.to_string()));
        }

        let (updated_tx, receipt) = self
            .store
            .transition_transaction_and_sign(
                &tx.id,
                TxStatus::Rejected,
                Some(json!({
                    "rejected": true,
                    "reason": reason.unwrap_or("Rejected by human operator"),
                })),
                None,
                self.policy_hash(),
                &self.receipt_engine,
            )
            .await?;

        let remaining_staged = self.store.count_staged_for_run(&tx.run_id).await?;
        let run_status = if remaining_staged == 0 {
            RunStatus::Committed
        } else {
            RunStatus::Staged
        };
        self.store
            .update_run_status(&tx.run_id, run_status)
            .await?;

        Ok(StagingDecisionResult {
            transaction: updated_tx,
            receipt,
            run_status,
        })
    }

    fn resolve_compensator_spec(
        &self,
        tx: &TransactionRecord,
    ) -> Result<CompensatorSpec, CompensatorError> {
        if let Some(comp_val) = &tx.compensator_json
            && let Ok(spec) = serde_json::from_value::<CompensatorSpec>(comp_val.clone())
        {
            return Ok(spec);
        }
        let rule = self
            .classifier
            .rule_for(&tx.tool_name)
            .ok_or_else(|| CompensatorError::MissingCompensator(tx.id.clone()))?;
        let comp = self
            .classifier
            .compensator_for(&tx.tool_name)
            .ok_or_else(|| CompensatorError::MissingCompensator(tx.id.clone()))?;

        let mut spec = self.classifier.build_compensator_spec(
            &rule.upstream,
            comp,
            &tx.request_json,
            tx.before_snapshot_json.as_ref(),
            tx.after_result_json.as_ref(),
        );
        if spec.undo_args.get("values").is_some_and(Value::is_null)
            && let Some(row) = tx
                .before_snapshot_json
                .as_ref()
                .and_then(|v| extract_json_path(v, "$.row"))
            && let Some(obj) = spec.undo_args.as_object_mut()
        {
            obj.insert("values".to_string(), row);
        }
        Ok(spec)
    }
}
