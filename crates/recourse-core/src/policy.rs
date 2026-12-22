use crate::Lane;
use crate::hash::{canonical_sha256_hex, extract_json_path, render_template};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PolicyError {
    #[error("failed to read policy config file: {0}")]
    Io(#[from] std::io::Error),
    #[error("failed to parse TOML policy config: {0}")]
    Toml(#[from] toml::de::Error),
    #[error("invalid policy rule for tool `{tool}`: {message}")]
    InvalidRule { tool: String, message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecourseConfig {
    pub version: u32,
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub lockfile: LockfileConfig,
    #[serde(default)]
    pub security: SecurityConfig,
    pub blast_radius: BlastRadiusConfig,
    #[serde(default)]
    pub upstreams: BTreeMap<String, UpstreamConfig>,
    #[serde(default)]
    pub rules: Vec<RuleConfig>,
    #[serde(default)]
    pub compensators: Vec<CompensatorConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecurityConfig {
    #[serde(default = "default_true")]
    pub enable_argument_guards: bool,
    #[serde(default = "default_true")]
    pub block_ssrf: bool,
    #[serde(default = "default_true")]
    pub block_path_traversal: bool,
    #[serde(default)]
    pub allowed_paths: Vec<String>,
    #[serde(default = "default_true")]
    pub enable_dlp_redaction: bool,
    #[serde(default = "default_max_response_bytes")]
    pub max_response_bytes: usize,
    #[serde(default = "default_true")]
    pub escalate_tainted_writes: bool,
    #[serde(default)]
    pub namespace_tools: bool,
    #[serde(default = "default_true")]
    pub reject_shadowed_tools: bool,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default)]
    pub allowed_origins: Vec<String>,
}

impl Default for SecurityConfig {
    fn default() -> Self {
        Self {
            enable_argument_guards: true,
            block_ssrf: true,
            block_path_traversal: true,
            allowed_paths: Vec::new(),
            enable_dlp_redaction: true,
            max_response_bytes: default_max_response_bytes(),
            escalate_tainted_writes: true,
            namespace_tools: false,
            reject_shadowed_tools: true,
            allowed_hosts: Vec::new(),
            allowed_origins: Vec::new(),
        }
    }
}

fn default_max_response_bytes() -> usize {
    crate::dlp::DEFAULT_MAX_RESPONSE_BYTES
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LockEnforcement {
    Strict,
    Warn,
    Disabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LockBlockMode {
    QuarantineTool,
    BlockAll,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockfileConfig {
    #[serde(default = "default_lockfile_path")]
    pub path: String,
    #[serde(default = "default_lock_enforcement")]
    pub enforcement: LockEnforcement,
    #[serde(default = "default_lock_block_mode")]
    pub block_mode: LockBlockMode,
    #[serde(default = "default_true")]
    pub strip_l3_from_discovery: bool,
}

impl Default for LockfileConfig {
    fn default() -> Self {
        Self {
            path: default_lockfile_path(),
            enforcement: default_lock_enforcement(),
            block_mode: default_lock_block_mode(),
            strip_l3_from_discovery: true,
        }
    }
}

fn default_lockfile_path() -> String {
    "recourse.lock".to_string()
}

fn default_lock_enforcement() -> LockEnforcement {
    LockEnforcement::Strict
}

fn default_lock_block_mode() -> LockBlockMode {
    LockBlockMode::QuarantineTool
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyConfig {
    pub listen_addr: String,
    pub database_url: String,
    #[serde(default)]
    pub signing_key_env: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlastRadiusConfig {
    pub max_writes_per_run: u64,
    pub max_spend_cents_per_run: u64,
    pub max_identical_calls: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamConfig {
    pub transport: String,
    pub endpoint: String,
    #[serde(default)]
    pub auth_header_env: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleConfig {
    pub tool: String,
    pub upstream: String,
    pub lane: Lane,
    #[serde(default)]
    pub resource_key_template: Option<String>,
    #[serde(default)]
    pub require_fresh_read: bool,
    #[serde(default)]
    pub untrusted_source: bool,
    #[serde(default)]
    pub spend_cents_path: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CompensatorConfig {
    pub tool: String,
    #[serde(default)]
    pub snapshot_tool: Option<String>,
    pub undo_tool: String,
    #[serde(default)]
    pub snapshot_param_map: BTreeMap<String, String>,
    #[serde(default)]
    pub param_map: BTreeMap<String, String>,
}

/// Concrete undo specification persisted with a committed L1 transaction.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompensatorSpec {
    pub upstream: String,
    pub undo_tool: String,
    pub undo_args: Value,
    pub snapshot_tool: Option<String>,
    pub snapshot_args: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BlockCode {
    PolicyBlocked,
    BlastRadiusWritesExceeded,
    BlastRadiusSpendExceeded,
    BlastRadiusIdenticalCallsExceeded,
    UnknownTool,
    ArgumentGuardViolation,
}

#[derive(Debug, Clone, PartialEq)]
pub enum LaneDecision {
    AllowL0 {
        upstream: String,
        resource_key: Option<String>,
    },
    AllowL1 {
        upstream: String,
        resource_key: Option<String>,
        require_fresh_read: bool,
        spend_cents: u64,
        compensator: Option<CompensatorConfig>,
    },
    StageL2 {
        upstream: String,
        resource_key: Option<String>,
        spend_cents: u64,
        reason: String,
    },
    BlockL3 {
        upstream: Option<String>,
        resource_key: Option<String>,
        code: BlockCode,
        reason: String,
    },
}

impl RecourseConfig {
    pub fn from_toml_str(input: &str) -> Result<Self, PolicyError> {
        let cfg: Self = toml::from_str(input)?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, PolicyError> {
        let raw = std::fs::read_to_string(path)?;
        Self::from_toml_str(&raw)
    }

    fn validate(&self) -> Result<(), PolicyError> {
        for rule in &self.rules {
            if rule.tool.trim().is_empty() {
                return Err(PolicyError::InvalidRule {
                    tool: rule.tool.clone(),
                    message: "tool name must not be empty".to_string(),
                });
            }
            if !self.upstreams.is_empty() && !self.upstreams.contains_key(&rule.upstream) {
                return Err(PolicyError::InvalidRule {
                    tool: rule.tool.clone(),
                    message: format!("unknown upstream `{}`", rule.upstream),
                });
            }
        }
        Ok(())
    }

    /// Computes a deterministic SHA-256 hash of the active policy rules, blast-radius caps,
    /// and compensator mappings (never includes runtime secret values).
    pub fn policy_hash(&self) -> String {
        let canonical_policy = json!({
            "version": self.version,
            "lockfile": self.lockfile,
            "security": self.security,
            "blast_radius": self.blast_radius,
            "upstreams": self.upstreams,
            "rules": self.rules,
            "compensators": self.compensators,
        });
        canonical_sha256_hex(&canonical_policy)
    }

    /// Returns a redacted copy safe for API responses and UI inspection.
    pub fn redacted_summary(&self) -> Value {
        json!({
            "version": self.version,
            "policy_hash": self.policy_hash(),
            "lockfile": self.lockfile,
            "security": self.security,
            "blast_radius": self.blast_radius,
            "upstreams": self.upstreams,
            "rules": self.rules,
            "compensators": self.compensators,
        })
    }
}

#[derive(Debug, Clone)]
pub struct LaneClassifier {
    config: RecourseConfig,
    policy_hash: String,
}

impl LaneClassifier {
    pub fn new(config: RecourseConfig) -> Self {
        let policy_hash = config.policy_hash();
        Self {
            config,
            policy_hash,
        }
    }

    pub fn config(&self) -> &RecourseConfig {
        &self.config
    }

    pub fn policy_hash(&self) -> &str {
        &self.policy_hash
    }

    pub fn rule_for(&self, tool_name: &str) -> Option<&RuleConfig> {
        self.config.rules.iter().find(|r| r.tool == tool_name)
    }

    pub fn compensator_for(&self, tool_name: &str) -> Option<&CompensatorConfig> {
        self.config.compensators.iter().find(|c| c.tool == tool_name)
    }

    /// Classifies a tool invocation into L0-L3, enforcing blast-radius and identical-call caps.
    pub fn classify(
        &self,
        tool_name: &str,
        args: &Value,
        current_writes: u64,
        current_spend_cents: u64,
        identical_call_count: u64,
    ) -> LaneDecision {
        self.classify_with_taint(
            tool_name,
            args,
            current_writes,
            current_spend_cents,
            identical_call_count,
            false,
        )
    }

    /// Classifies a tool invocation into L0-L3 and applies dynamic taint escalation:
    /// when `run_tainted` is true and `security.escalate_tainted_writes` is enabled,
    /// any `L1` write is automatically escalated to `L2` staging.
    pub fn classify_with_taint(
        &self,
        tool_name: &str,
        args: &Value,
        current_writes: u64,
        current_spend_cents: u64,
        identical_call_count: u64,
        run_tainted: bool,
    ) -> LaneDecision {
        let Some(rule) = self.rule_for(tool_name) else {
            return LaneDecision::BlockL3 {
                upstream: None,
                resource_key: None,
                code: BlockCode::UnknownTool,
                reason: format!("tool `{tool_name}` is not permitted by active recourse.toml policy"),
            };
        };

        let resource_key = rule
            .resource_key_template
            .as_deref()
            .map(|tpl| render_template(tpl, args));

        if rule.lane == Lane::L3 {
            return LaneDecision::BlockL3 {
                upstream: Some(rule.upstream.clone()),
                resource_key,
                code: BlockCode::PolicyBlocked,
                reason: rule.reason.clone().unwrap_or_else(|| {
                    format!("tool `{tool_name}` is blocked in Lane L3 by policy")
                }),
            };
        }

        if identical_call_count >= self.config.blast_radius.max_identical_calls {
            return LaneDecision::BlockL3 {
                upstream: Some(rule.upstream.clone()),
                resource_key,
                code: BlockCode::BlastRadiusIdenticalCallsExceeded,
                reason: format!(
                    "identical call cap exceeded for `{tool_name}` (limit: {})",
                    self.config.blast_radius.max_identical_calls
                ),
            };
        }

        let spend_cents = extract_spend_cents(rule, args);

        match rule.lane {
            Lane::L0 => LaneDecision::AllowL0 {
                upstream: rule.upstream.clone(),
                resource_key,
            },
            Lane::L1 => {
                if current_writes >= self.config.blast_radius.max_writes_per_run {
                    return LaneDecision::BlockL3 {
                        upstream: Some(rule.upstream.clone()),
                        resource_key,
                        code: BlockCode::BlastRadiusWritesExceeded,
                        reason: format!(
                            "blast-radius write limit exceeded ({}/{})",
                            current_writes, self.config.blast_radius.max_writes_per_run
                        ),
                    };
                }
                if current_spend_cents.saturating_add(spend_cents)
                    > self.config.blast_radius.max_spend_cents_per_run
                {
                    return LaneDecision::BlockL3 {
                        upstream: Some(rule.upstream.clone()),
                        resource_key,
                        code: BlockCode::BlastRadiusSpendExceeded,
                        reason: format!(
                            "blast-radius spend limit exceeded ({} + {} > {} cents)",
                            current_spend_cents,
                            spend_cents,
                            self.config.blast_radius.max_spend_cents_per_run
                        ),
                    };
                }
                if run_tainted && self.config.security.escalate_tainted_writes {
                    return LaneDecision::StageL2 {
                        upstream: rule.upstream.clone(),
                        resource_key,
                        spend_cents,
                        reason: "Escalated to L2: run tainted by untrusted external data"
                            .to_string(),
                    };
                }
                LaneDecision::AllowL1 {
                    upstream: rule.upstream.clone(),
                    resource_key,
                    require_fresh_read: rule.require_fresh_read,
                    spend_cents,
                    compensator: self.compensator_for(tool_name).cloned(),
                }
            }
            Lane::L2 => {
                if current_writes >= self.config.blast_radius.max_writes_per_run {
                    return LaneDecision::BlockL3 {
                        upstream: Some(rule.upstream.clone()),
                        resource_key,
                        code: BlockCode::BlastRadiusWritesExceeded,
                        reason: format!(
                            "blast-radius write limit exceeded ({}/{})",
                            current_writes, self.config.blast_radius.max_writes_per_run
                        ),
                    };
                }
                if current_spend_cents.saturating_add(spend_cents)
                    > self.config.blast_radius.max_spend_cents_per_run
                {
                    return LaneDecision::BlockL3 {
                        upstream: Some(rule.upstream.clone()),
                        resource_key,
                        code: BlockCode::BlastRadiusSpendExceeded,
                        reason: format!(
                            "blast-radius spend limit exceeded ({} + {} > {} cents)",
                            current_spend_cents,
                            spend_cents,
                            self.config.blast_radius.max_spend_cents_per_run
                        ),
                    };
                }
                LaneDecision::StageL2 {
                    upstream: rule.upstream.clone(),
                    resource_key,
                    spend_cents,
                    reason: rule.description.clone().unwrap_or_else(|| {
                        format!("tool `{tool_name}` requires human approval in Lane L2")
                    }),
                }
            }
            Lane::L3 => unreachable!("handled above"),
        }
    }

    /// Resolves declarative `snapshot_param_map` against `request` to prepare a before-state read call.
    pub fn build_snapshot_args(&self, comp: &CompensatorConfig, request: &Value) -> Value {
        let context = json!({ "request": request });
        map_params(&comp.snapshot_param_map, &context)
    }

    /// Resolves declarative `param_map` against `request`, `before`, and `after` payloads to construct
    /// the exact compensating undo call stored in the WAL.
    pub fn build_compensator_spec(
        &self,
        upstream: &str,
        comp: &CompensatorConfig,
        request: &Value,
        before: Option<&Value>,
        after: Option<&Value>,
    ) -> CompensatorSpec {
        let context = json!({
            "request": request,
            "before": before.cloned().unwrap_or(Value::Null),
            "after": after.cloned().unwrap_or(Value::Null),
        });
        let undo_args = map_params(&comp.param_map, &context);
        let snapshot_args = comp
            .snapshot_tool
            .as_ref()
            .map(|_| map_params(&comp.snapshot_param_map, &context));
        CompensatorSpec {
            upstream: upstream.to_string(),
            undo_tool: comp.undo_tool.clone(),
            undo_args,
            snapshot_tool: comp.snapshot_tool.clone(),
            snapshot_args,
        }
    }
}

fn map_params(param_map: &BTreeMap<String, String>, context: &Value) -> Value {
    let mut obj = Map::new();
    for (target_key, expr) in param_map {
        let resolved = if expr.starts_with('$') {
            extract_json_path(context, expr).unwrap_or(Value::Null)
        } else {
            Value::String(expr.clone())
        };
        obj.insert(target_key.clone(), resolved);
    }
    Value::Object(obj)
}

fn extract_spend_cents(rule: &RuleConfig, args: &Value) -> u64 {
    let Some(path) = rule.spend_cents_path.as_deref() else {
        return 0;
    };
    let context = json!({ "request": args });
    let extracted = extract_json_path(&context, path).or_else(|| extract_json_path(args, path));
    match extracted {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SAMPLE_TOML: &str = r#"
version = 1

[proxy]
listen_addr = "127.0.0.1:4310"
database_url = "sqlite://recourse.db"

[blast_radius]
max_writes_per_run = 3
max_spend_cents_per_run = 50000
max_identical_calls = 2

[upstreams.postgres]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/postgres"

[upstreams.tickets]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/tickets"

[upstreams.stripe]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/stripe"

[[rules]]
tool = "select_rows"
upstream = "postgres"
lane = "L0"
resource_key_template = "postgres:{table}:{id}"

[[rules]]
tool = "update_row"
upstream = "postgres"
lane = "L1"
resource_key_template = "postgres:{table}:{id}"
require_fresh_read = true

[[rules]]
tool = "create_ticket"
upstream = "tickets"
lane = "L1"
resource_key_template = "tickets:{customer_id}"

[[rules]]
tool = "issue_refund"
upstream = "stripe"
lane = "L2"
resource_key_template = "stripe:refund:{charge_id}"
spend_cents_path = "$.request.amount_cents"

[[rules]]
tool = "drop_table"
upstream = "postgres"
lane = "L3"
reason = "Destructive DDL blocked"

[[compensators]]
tool = "update_row"
snapshot_tool = "select_rows"
undo_tool = "update_row"
[compensators.snapshot_param_map]
table = "$.request.table"
id = "$.request.id"
[compensators.param_map]
table = "$.request.table"
id = "$.request.id"
values = "$.before.row"
"#;

    #[test]
    fn classifies_lanes_l0_through_l3() {
        let cfg = RecourseConfig::from_toml_str(SAMPLE_TOML).expect("valid config");
        let classifier = LaneClassifier::new(cfg);

        let d0 = classifier.classify(
            "select_rows",
            &json!({ "table": "customers", "id": "cust_42" }),
            0,
            0,
            0,
        );
        assert!(matches!(
            d0,
            LaneDecision::AllowL0 {
                resource_key: Some(ref k),
                ..
            } if k == "postgres:customers:cust_42"
        ));

        let d1 = classifier.classify(
            "update_row",
            &json!({ "table": "customers", "id": "cust_42", "values": { "tier": "enterprise" } }),
            0,
            0,
            0,
        );
        assert!(matches!(
            d1,
            LaneDecision::AllowL1 {
                require_fresh_read: true,
                compensator: Some(_),
                ..
            }
        ));

        let d2 = classifier.classify(
            "issue_refund",
            &json!({ "charge_id": "ch_99", "amount_cents": 25000 }),
            1,
            0,
            0,
        );
        assert!(matches!(
            d2,
            LaneDecision::StageL2 {
                spend_cents: 25000,
                ..
            }
        ));

        let d3 = classifier.classify("drop_table", &json!({ "table": "customers" }), 0, 0, 0);
        assert!(matches!(
            d3,
            LaneDecision::BlockL3 {
                code: BlockCode::PolicyBlocked,
                ..
            }
        ));
    }

    #[test]
    fn rejects_blast_radius_writes_spend_and_identical_calls() {
        let cfg = RecourseConfig::from_toml_str(SAMPLE_TOML).expect("valid config");
        let classifier = LaneClassifier::new(cfg);

        let write_cap = classifier.classify(
            "create_ticket",
            &json!({ "customer_id": "cust_42" }),
            3,
            0,
            0,
        );
        assert!(matches!(
            write_cap,
            LaneDecision::BlockL3 {
                code: BlockCode::BlastRadiusWritesExceeded,
                ..
            }
        ));

        let spend_cap = classifier.classify(
            "issue_refund",
            &json!({ "charge_id": "ch_99", "amount_cents": 60000 }),
            0,
            0,
            0,
        );
        assert!(matches!(
            spend_cap,
            LaneDecision::BlockL3 {
                code: BlockCode::BlastRadiusSpendExceeded,
                ..
            }
        ));

        let identical_cap = classifier.classify(
            "select_rows",
            &json!({ "table": "customers", "id": "cust_42" }),
            0,
            0,
            2,
        );
        assert!(matches!(
            identical_cap,
            LaneDecision::BlockL3 {
                code: BlockCode::BlastRadiusIdenticalCallsExceeded,
                ..
            }
        ));
    }

    #[test]
    fn builds_compensator_spec_from_json_paths() {
        let cfg = RecourseConfig::from_toml_str(SAMPLE_TOML).expect("valid config");
        let classifier = LaneClassifier::new(cfg);
        let comp = classifier.compensator_for("update_row").unwrap();
        let spec = classifier.build_compensator_spec(
            "postgres",
            comp,
            &json!({ "table": "customers", "id": "cust_42", "values": { "tier": "enterprise" } }),
            Some(&json!({ "row": { "tier": "pro", "plan_cents": 4900 } })),
            None,
        );
        assert_eq!(spec.undo_tool, "update_row");
        assert_eq!(spec.undo_args["table"], json!("customers"));
        assert_eq!(spec.undo_args["id"], json!("cust_42"));
        assert_eq!(
            spec.undo_args["values"],
            json!({ "tier": "pro", "plan_cents": 4900 })
        );
    }

    #[test]
    fn parses_repo_root_recourse_toml() {
        let raw = include_str!("../../../recourse.toml");
        let cfg = RecourseConfig::from_toml_str(raw).expect("root recourse.toml must parse cleanly");
        assert_eq!(cfg.blast_radius.max_spend_cents_per_run, 50000);
        assert_eq!(cfg.lockfile.path, "recourse.lock");
        assert_eq!(cfg.lockfile.enforcement, LockEnforcement::Strict);
        assert_eq!(cfg.lockfile.block_mode, LockBlockMode::QuarantineTool);
        assert!(cfg.lockfile.strip_l3_from_discovery);
        let classifier = LaneClassifier::new(cfg);
        assert!(matches!(
            classifier.classify("select_rows", &json!({ "table": "customers", "id": "c1" }), 0, 0, 0),
            LaneDecision::AllowL0 { .. }
        ));
        assert!(matches!(
            classifier.classify("drop_table", &json!({ "table": "customers" }), 0, 0, 0),
            LaneDecision::BlockL3 { code: BlockCode::PolicyBlocked, .. }
        ));
    }
}
