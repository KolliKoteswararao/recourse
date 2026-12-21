use crate::hash::canonical_sha256_hex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConcurrencyError {
    #[error("stale read on `{resource_key}`: snapshot etag {expected_etag} != live etag {actual_etag}")]
    StaleRead {
        resource_key: String,
        expected_etag: String,
        actual_etag: String,
    },
    #[error("missing read snapshot for `{resource_key}` before guarded write")]
    MissingReadSnapshot { resource_key: String },
    #[error("rollback conflict on `{resource_key}`: after_etag {expected_etag} != live etag {actual_etag}")]
    RollbackConflict {
        resource_key: String,
        expected_etag: String,
        actual_etag: String,
    },
}

/// Tracks `read_snapshots` (`resource_key -> etag_hash`) per `run_id` and enforces
/// optimistic concurrency preconditions for both writes and LIFO rollbacks.
#[derive(Debug, Default, Clone)]
pub struct ConcurrencyGuard {
    snapshots: HashMap<(String, String), String>,
}

impl ConcurrencyGuard {
    pub fn new() -> Self {
        Self::default()
    }

    /// Computes a deterministic ETag hash from any resource JSON representation.
    pub fn compute_etag(resource_value: &Value) -> String {
        canonical_sha256_hex(resource_value)
    }

    pub fn record_read(&mut self, run_id: &str, resource_key: &str, etag_hash: &str) {
        self.snapshots.insert(
            (run_id.to_string(), resource_key.to_string()),
            etag_hash.to_string(),
        );
    }

    pub fn get_recorded_etag(&self, run_id: &str, resource_key: &str) -> Option<&str> {
        self.snapshots
            .get(&(run_id.to_string(), resource_key.to_string()))
            .map(|s| s.as_str())
    }

    /// Validates that a resource's live ETag matches the ETag captured during an earlier read
    /// in the same run. When `require_fresh_read` is true, missing snapshots are rejected.
    pub fn verify_write_precondition(
        &self,
        run_id: &str,
        resource_key: &str,
        current_live_etag: &str,
        require_fresh_read: bool,
    ) -> Result<(), ConcurrencyError> {
        let recorded = self.get_recorded_etag(run_id, resource_key);
        Self::check_read_match(
            recorded,
            current_live_etag,
            resource_key,
            require_fresh_read,
        )
    }

    pub fn check_read_match(
        recorded_etag: Option<&str>,
        current_live_etag: &str,
        resource_key: &str,
        require_fresh_read: bool,
    ) -> Result<(), ConcurrencyError> {
        match recorded_etag {
            Some(expected) if expected == current_live_etag => Ok(()),
            Some(expected) => Err(ConcurrencyError::StaleRead {
                resource_key: resource_key.to_string(),
                expected_etag: expected.to_string(),
                actual_etag: current_live_etag.to_string(),
            }),
            None if require_fresh_read => Err(ConcurrencyError::MissingReadSnapshot {
                resource_key: resource_key.to_string(),
            }),
            None => Ok(()),
        }
    }

    /// Validates before executing a LIFO rollback that the live resource state still matches
    /// the post-transaction ETag (`after_etag`), preventing silent clobbering of human edits.
    pub fn check_rollback_precondition(
        after_etag: Option<&str>,
        current_live_etag: &str,
        resource_key: &str,
    ) -> Result<(), ConcurrencyError> {
        if let Some(expected) = after_etag
            && expected != current_live_etag
        {
            return Err(ConcurrencyError::RollbackConflict {
                resource_key: resource_key.to_string(),
                expected_etag: expected.to_string(),
                actual_etag: current_live_etag.to_string(),
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blocks_stale_write_when_resource_changed_after_read() {
        let mut guard = ConcurrencyGuard::new();
        let initial_etag = ConcurrencyGuard::compute_etag(&json!({ "tier": "pro" }));
        let modified_etag = ConcurrencyGuard::compute_etag(&json!({ "tier": "vip" }));

        guard.record_read("run_1", "postgres:customers:cust_42", &initial_etag);

        assert!(
            guard
                .verify_write_precondition(
                    "run_1",
                    "postgres:customers:cust_42",
                    &initial_etag,
                    true,
                )
                .is_ok()
        );

        let err = guard
            .verify_write_precondition("run_1", "postgres:customers:cust_42", &modified_etag, true)
            .unwrap_err();
        assert!(matches!(err, ConcurrencyError::StaleRead { .. }));
    }

    #[test]
    fn blocks_rollback_when_human_edited_record() {
        let after_etag = ConcurrencyGuard::compute_etag(&json!({ "tier": "enterprise" }));
        let human_etag = ConcurrencyGuard::compute_etag(&json!({ "tier": "custom_manual" }));

        let err = ConcurrencyGuard::check_rollback_precondition(
            Some(&after_etag),
            &human_etag,
            "postgres:customers:cust_42",
        )
        .unwrap_err();
        assert!(matches!(err, ConcurrencyError::RollbackConflict { .. }));
    }
}
