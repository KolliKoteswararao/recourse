use serde::{Deserialize, Serialize};
use std::fmt;

pub mod dlp;
pub mod guard;
pub mod guards;
pub mod hash;
pub mod lockfile;
pub mod policy;
pub mod receipt;

pub use dlp::{DEFAULT_MAX_RESPONSE_BYTES, DlpReport, TRUNCATION_MARKER, redact_string, scrub_response_value};
pub use guard::{ConcurrencyError, ConcurrencyGuard};
pub use guards::{ArgumentGuardConfig, ArgumentViolation, GuardViolationKind, inspect_tool_arguments};
pub use hash::{
    canonical_json_string, canonical_sha256_hex, canonicalize_json, extract_json_path,
    render_template, sha256_hex,
};
pub use lockfile::{
    DiffToken, DiffTokenKind, FieldDiff, LockVerificationReport, Lockfile, LockfileError,
    McpTool, SchemaDiff, ToolFingerprint, ToolShadowingCollision, ToolVerificationItem,
    ToolVerificationStatus, apply_tool_namespacing, compute_schema_diff,
    detect_suspicious_markers, detect_tool_shadowing, verify_multi_server_tools_list,
    verify_tools_list, word_diff,
};
pub use policy::{
    BlastRadiusConfig, BlockCode, CompensatorConfig, CompensatorSpec, LaneClassifier,
    LaneDecision, LockBlockMode, LockEnforcement, LockfileConfig, PolicyError, ProxyConfig,
    RecourseConfig, RuleConfig, SecurityConfig, UpstreamConfig,
};
pub use receipt::{
    GENESIS_HASH, Receipt, ReceiptEngine, ReceiptError, ReceiptVerificationInput,
    TransactionPayload, VerificationReport,
};

/// Deterministic execution lane enforced by Recourse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Lane {
    L0,
    L1,
    L2,
    L3,
}

impl Lane {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::L0 => "L0",
            Self::L1 => "L1",
            Self::L2 => "L2",
            Self::L3 => "L3",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "L0" => Some(Self::L0),
            "L1" => Some(Self::L1),
            "L2" => Some(Self::L2),
            "L3" => Some(Self::L3),
            _ => None,
        }
    }
}

impl fmt::Display for Lane {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Lifecycle state of an agent run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RunStatus {
    Active,
    Committed,
    Staged,
    RolledBack,
    Conflict,
    Failed,
}

impl RunStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Active => "ACTIVE",
            Self::Committed => "COMMITTED",
            Self::Staged => "STAGED",
            Self::RolledBack => "ROLLED_BACK",
            Self::Conflict => "CONFLICT",
            Self::Failed => "FAILED",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "ACTIVE" => Some(Self::Active),
            "COMMITTED" => Some(Self::Committed),
            "STAGED" => Some(Self::Staged),
            "ROLLED_BACK" => Some(Self::RolledBack),
            "CONFLICT" => Some(Self::Conflict),
            "FAILED" => Some(Self::Failed),
            _ => None,
        }
    }
}

impl fmt::Display for RunStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Lifecycle state of an individual tool transaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TxStatus {
    Pending,
    Committed,
    Staged,
    Approved,
    Rejected,
    RolledBack,
    Conflict,
    Unresolved,
    Blocked,
}

impl TxStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::Committed => "COMMITTED",
            Self::Staged => "STAGED",
            Self::Approved => "APPROVED",
            Self::Rejected => "REJECTED",
            Self::RolledBack => "ROLLED_BACK",
            Self::Conflict => "CONFLICT",
            Self::Unresolved => "UNRESOLVED",
            Self::Blocked => "BLOCKED",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "PENDING" => Some(Self::Pending),
            "COMMITTED" => Some(Self::Committed),
            "STAGED" => Some(Self::Staged),
            "APPROVED" => Some(Self::Approved),
            "REJECTED" => Some(Self::Rejected),
            "ROLLED_BACK" => Some(Self::RolledBack),
            "CONFLICT" => Some(Self::Conflict),
            "UNRESOLVED" => Some(Self::Unresolved),
            "BLOCKED" => Some(Self::Blocked),
            _ => None,
        }
    }
}

impl fmt::Display for TxStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}
