use crate::hash::{canonical_sha256_hex, sha256_hex};
use crate::{Lane, TxStatus};
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand_core::OsRng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;
use uuid::Uuid;

pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Error)]
pub enum ReceiptError {
    #[error("invalid Ed25519 key material: {0}")]
    InvalidKey(String),
    #[error("invalid hex encoding: {0}")]
    Hex(#[from] hex::FromHexError),
}

/// Canonical transaction fields hashed into `payload_hash`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TransactionPayload {
    pub tx_id: String,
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
}

impl TransactionPayload {
    pub fn compute_payload_hash(&self) -> String {
        let value = json!({
            "tx_id": self.tx_id,
            "run_id": self.run_id,
            "seq_no": self.seq_no,
            "idempotency_key": self.idempotency_key,
            "tool_name": self.tool_name,
            "lane": self.lane.as_str(),
            "status": self.status.as_str(),
            "request_json": self.request_json,
            "before_snapshot_json": self.before_snapshot_json,
            "after_result_json": self.after_result_json,
            "resource_key": self.resource_key,
            "resource_etag": self.resource_etag,
            "compensator_json": self.compensator_json,
        });
        canonical_sha256_hex(&value)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Receipt {
    pub id: String,
    pub tx_id: String,
    pub run_id: String,
    pub seq_no: i64,
    pub policy_hash: String,
    pub prev_hash: String,
    pub payload_hash: String,
    pub signature_ed25519: String,
    pub public_key: String,
    pub created_at: DateTime<Utc>,
}

impl Receipt {
    /// Deterministic message signed by Ed25519 and verified identically in Rust and browser WebCrypto.
    pub fn signing_message(&self) -> String {
        format!(
            "recourse-v1:{}:{}:{}:{}:{}:{}",
            self.run_id, self.tx_id, self.seq_no, self.policy_hash, self.prev_hash, self.payload_hash
        )
    }

    /// Hash-chain link passed into the next receipt's `prev_hash`.
    pub fn chain_hash(&self) -> String {
        sha256_hex(self.signing_message().as_bytes())
    }
}

#[derive(Debug, Clone)]
pub struct ReceiptVerificationInput<'a> {
    pub receipt: &'a Receipt,
    pub payload: Option<&'a TransactionPayload>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VerificationReport {
    pub valid: bool,
    pub checked_count: usize,
    pub broken_at_seq: Option<i64>,
    pub failure_reason: Option<String>,
    pub head_hash: Option<String>,
}

#[derive(Clone)]
pub struct ReceiptEngine {
    signing_key: SigningKey,
}

impl ReceiptEngine {
    pub fn generate() -> Self {
        let mut csprng = OsRng;
        let signing_key = SigningKey::generate(&mut csprng);
        Self { signing_key }
    }

    pub fn from_seed_bytes(seed: [u8; 32]) -> Self {
        Self {
            signing_key: SigningKey::from_bytes(&seed),
        }
    }

    pub fn from_seed_hex(hex_seed: &str) -> Result<Self, ReceiptError> {
        let bytes = hex::decode(hex_seed.trim())?;
        let arr: [u8; 32] = bytes.try_into().map_err(|_| {
            ReceiptError::InvalidKey("Ed25519 seed must be exactly 32 bytes (64 hex chars)".into())
        })?;
        Ok(Self::from_seed_bytes(arr))
    }

    pub fn seed_hex(&self) -> String {
        hex::encode(self.signing_key.to_bytes())
    }

    pub fn public_key_hex(&self) -> String {
        hex::encode(self.signing_key.verifying_key().to_bytes())
    }

    /// Signs a transaction payload and binds it to `policy_hash` and `prev_hash`.
    pub fn sign_transaction(
        &self,
        payload: &TransactionPayload,
        policy_hash: &str,
        prev_hash: &str,
    ) -> Receipt {
        self.sign_transaction_with_seq(payload, payload.seq_no, policy_hash, prev_hash)
    }

    /// Signs a transaction payload using an explicit ledger receipt `seq_no`
    /// (used when appending lifecycle transition receipts such as `ROLLED_BACK` or `APPROVED`).
    pub fn sign_transaction_with_seq(
        &self,
        payload: &TransactionPayload,
        receipt_seq_no: i64,
        policy_hash: &str,
        prev_hash: &str,
    ) -> Receipt {
        let payload_hash = payload.compute_payload_hash();
        let mut receipt = Receipt {
            id: format!("rcpt_{}", Uuid::new_v4().simple()),
            tx_id: payload.tx_id.clone(),
            run_id: payload.run_id.clone(),
            seq_no: receipt_seq_no,
            policy_hash: policy_hash.to_string(),
            prev_hash: prev_hash.to_string(),
            payload_hash,
            signature_ed25519: String::new(),
            public_key: self.public_key_hex(),
            created_at: Utc::now(),
        };
        let msg = receipt.signing_message();
        let sig: Signature = self.signing_key.sign(msg.as_bytes());
        receipt.signature_ed25519 = hex::encode(sig.to_bytes());
        receipt
    }

    /// Verifies an ordered sequence of receipts (and optional transaction payloads) from genesis.
    pub fn verify_chain(entries: &[ReceiptVerificationInput<'_>]) -> VerificationReport {
        if entries.is_empty() {
            return VerificationReport {
                valid: true,
                checked_count: 0,
                broken_at_seq: None,
                failure_reason: None,
                head_hash: None,
            };
        }

        let mut expected_prev = GENESIS_HASH.to_string();
        let mut last_seq: Option<i64> = None;
        let mut head_hash: Option<String> = None;

        for (idx, entry) in entries.iter().enumerate() {
            let receipt = entry.receipt;

            if let Some(prev_seq) = last_seq
                && receipt.seq_no <= prev_seq
            {
                return VerificationReport {
                    valid: false,
                    checked_count: idx,
                    broken_at_seq: Some(receipt.seq_no),
                    failure_reason: Some(format!(
                        "non-monotonic seq_no {} after {}",
                        receipt.seq_no, prev_seq
                    )),
                    head_hash,
                };
            }
            last_seq = Some(receipt.seq_no);

            if receipt.prev_hash != expected_prev {
                return VerificationReport {
                    valid: false,
                    checked_count: idx,
                    broken_at_seq: Some(receipt.seq_no),
                    failure_reason: Some(format!(
                        "prev_hash mismatch at seq {}: expected {}, got {}",
                        receipt.seq_no, expected_prev, receipt.prev_hash
                    )),
                    head_hash,
                };
            }

            if let Some(payload) = entry.payload {
                let recomputed = payload.compute_payload_hash();
                if recomputed != receipt.payload_hash {
                    return VerificationReport {
                        valid: false,
                        checked_count: idx,
                        broken_at_seq: Some(receipt.seq_no),
                        failure_reason: Some(format!(
                            "payload_hash mismatch at seq {}: transaction payload tampered",
                            receipt.seq_no
                        )),
                        head_hash,
                    };
                }
            }

            if let Err(reason) = verify_ed25519_signature(receipt) {
                return VerificationReport {
                    valid: false,
                    checked_count: idx,
                    broken_at_seq: Some(receipt.seq_no),
                    failure_reason: Some(reason),
                    head_hash,
                };
            }

            let next_hash = receipt.chain_hash();
            expected_prev = next_hash.clone();
            head_hash = Some(next_hash);
        }

        VerificationReport {
            valid: true,
            checked_count: entries.len(),
            broken_at_seq: None,
            failure_reason: None,
            head_hash,
        }
    }
}

fn verify_ed25519_signature(receipt: &Receipt) -> Result<(), String> {
    let pk_bytes = hex::decode(&receipt.public_key)
        .map_err(|e| format!("invalid public key hex at seq {}: {e}", receipt.seq_no))?;
    let pk_arr: [u8; 32] = pk_bytes
        .try_into()
        .map_err(|_| format!("public key at seq {} must be 32 bytes", receipt.seq_no))?;
    let verifying_key = VerifyingKey::from_bytes(&pk_arr)
        .map_err(|e| format!("invalid Ed25519 public key at seq {}: {e}", receipt.seq_no))?;

    let sig_bytes = hex::decode(&receipt.signature_ed25519)
        .map_err(|e| format!("invalid signature hex at seq {}: {e}", receipt.seq_no))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| format!("signature at seq {} must be 64 bytes", receipt.seq_no))?;
    let signature = Signature::from_bytes(&sig_arr);

    verifying_key
        .verify(receipt.signing_message().as_bytes(), &signature)
        .map_err(|_| {
            format!(
                "Ed25519 signature verification failed at seq {}",
                receipt.seq_no
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload(seq_no: i64, tier: &str) -> TransactionPayload {
        TransactionPayload {
            tx_id: format!("tx_{seq_no}"),
            run_id: "run_test".to_string(),
            seq_no,
            idempotency_key: format!("idem_{seq_no}"),
            tool_name: "update_row".to_string(),
            lane: Lane::L1,
            status: TxStatus::Committed,
            request_json: json!({ "table": "customers", "id": "cust_42", "values": { "tier": tier } }),
            before_snapshot_json: Some(json!({ "tier": "pro" })),
            after_result_json: Some(json!({ "tier": tier })),
            resource_key: Some("postgres:customers:cust_42".to_string()),
            resource_etag: Some("etag_1".to_string()),
            compensator_json: None,
        }
    }

    #[test]
    fn signs_and_verifies_receipt_chain() {
        let engine = ReceiptEngine::generate();
        let p1 = sample_payload(1, "enterprise");
        let r1 = engine.sign_transaction(&p1, "policy_abc", GENESIS_HASH);

        let p2 = sample_payload(2, "vip");
        let r2 = engine.sign_transaction(&p2, "policy_abc", &r1.chain_hash());

        let report = ReceiptEngine::verify_chain(&[
            ReceiptVerificationInput {
                receipt: &r1,
                payload: Some(&p1),
            },
            ReceiptVerificationInput {
                receipt: &r2,
                payload: Some(&p2),
            },
        ]);
        assert!(report.valid);
        assert_eq!(report.checked_count, 2);
        assert_eq!(report.broken_at_seq, None);
    }

    #[test]
    fn detects_single_byte_mutation_in_past_transaction() {
        let engine = ReceiptEngine::generate();
        let p1 = sample_payload(1, "enterprise");
        let r1 = engine.sign_transaction(&p1, "policy_abc", GENESIS_HASH);

        let p2 = sample_payload(2, "vip");
        let r2 = engine.sign_transaction(&p2, "policy_abc", &r1.chain_hash());

        // Tamper 1 byte in p1 after signing
        let mut tampered_p1 = p1.clone();
        tampered_p1.request_json =
            json!({ "table": "customers", "id": "cust_42", "values": { "tier": "enterprisz" } });

        let report = ReceiptEngine::verify_chain(&[
            ReceiptVerificationInput {
                receipt: &r1,
                payload: Some(&tampered_p1),
            },
            ReceiptVerificationInput {
                receipt: &r2,
                payload: Some(&p2),
            },
        ]);
        assert!(!report.valid);
        assert_eq!(report.broken_at_seq, Some(1));
    }

    #[test]
    fn detects_signature_or_chain_tampering() {
        let engine = ReceiptEngine::generate();
        let p1 = sample_payload(1, "enterprise");
        let r1 = engine.sign_transaction(&p1, "policy_abc", GENESIS_HASH);

        let p2 = sample_payload(2, "vip");
        let mut r2 = engine.sign_transaction(&p2, "policy_abc", &r1.chain_hash());
        // Flip one hex char in r2.signature_ed25519
        let mut chars: Vec<char> = r2.signature_ed25519.chars().collect();
        chars[0] = if chars[0] == 'a' { 'b' } else { 'a' };
        r2.signature_ed25519 = chars.into_iter().collect();

        let report = ReceiptEngine::verify_chain(&[
            ReceiptVerificationInput {
                receipt: &r1,
                payload: Some(&p1),
            },
            ReceiptVerificationInput {
                receipt: &r2,
                payload: Some(&p2),
            },
        ]);
        assert!(!report.valid);
        assert_eq!(report.broken_at_seq, Some(2));
    }
}
