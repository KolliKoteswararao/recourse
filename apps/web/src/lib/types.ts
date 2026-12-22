export type Lane = "L0" | "L1" | "L2" | "L3";

export type RunStatus =
  | "ACTIVE"
  | "COMMITTED"
  | "STAGED"
  | "ROLLED_BACK"
  | "CONFLICT"
  | "FAILED";

export type TxStatus =
  | "PENDING"
  | "COMMITTED"
  | "STAGED"
  | "APPROVED"
  | "REJECTED"
  | "ROLLED_BACK"
  | "CONFLICT"
  | "UNRESOLVED"
  | "BLOCKED";

export type DemoScenario =
  | "standard"
  | "human_conflict"
  | "race_condition"
  | "rug_pull";

export interface RunRecord {
  id: string;
  agent_id: string;
  delegator_id: string;
  status: RunStatus;
  blast_writes_count: number;
  blast_spend_cents: number;
  tainted?: boolean;
  created_at: string;
  updated_at: string;
}

export interface CompensatorSpec {
  upstream: string;
  undo_tool: string;
  undo_args: Record<string, unknown>;
  snapshot_tool: string | null;
  snapshot_args: Record<string, unknown> | null;
}

export interface TransactionRecord {
  id: string;
  run_id: string;
  seq_no: number;
  idempotency_key: string;
  tool_name: string;
  lane: Lane;
  status: TxStatus;
  request_json: Record<string, unknown>;
  before_snapshot_json: Record<string, unknown> | null;
  after_result_json: Record<string, unknown> | null;
  resource_key: string | null;
  resource_etag: string | null;
  compensator_json: CompensatorSpec | null;
  latency_ms: number;
  redacted_count?: number;
  redacted_types?: string[];
  created_at: string;
}

export interface Receipt {
  id: string;
  tx_id: string;
  run_id: string;
  seq_no: number;
  policy_hash: string;
  prev_hash: string;
  payload_hash: string;
  signature_ed25519: string;
  public_key: string;
  created_at: string;
}

export interface ReadSnapshotRecord {
  id: string;
  run_id: string;
  resource_key: string;
  etag_hash: string;
  captured_at: string;
}

export interface VerificationReport {
  valid: boolean;
  checked_count: number;
  broken_at_seq: number | null;
  failure_reason: string | null;
  head_hash: string | null;
}

export interface RunDetail {
  run: RunRecord;
  transactions: TransactionRecord[];
  receipts: Receipt[];
  read_snapshots: ReadSnapshotRecord[];
  verification: VerificationReport;
}

export interface RollbackStepResult {
  tx_id: string;
  seq_no: number;
  tool_name: string;
  undo_tool: string;
  status: TxStatus;
  receipt_id: string;
  error: string | null;
}

export interface ConflictDetail {
  tx_id: string;
  seq_no: number;
  tool_name: string;
  resource_key: string;
  expected_etag: string;
  actual_etag: string;
  expected_state: Record<string, unknown> | null;
  live_state: Record<string, unknown>;
}

export interface RollbackReport {
  run_id: string;
  status: RunStatus;
  steps: RollbackStepResult[];
  rejected_staged_count: number;
  conflict: ConflictDetail | null;
}

export interface PolicyRule {
  tool: string;
  upstream: string;
  lane: Lane;
  resource_key_template?: string;
  require_fresh_read?: boolean;
  untrusted_source?: boolean;
  spend_cents_path?: string;
  reason?: string;
  description?: string;
}

export interface SecurityConfigSummary {
  enable_argument_guards: boolean;
  block_ssrf: boolean;
  block_path_traversal: boolean;
  allowed_paths: string[];
  enable_dlp_redaction: boolean;
  max_response_bytes: number;
  escalate_tainted_writes: boolean;
  namespace_tools: boolean;
  reject_shadowed_tools: boolean;
  allowed_hosts: string[];
  allowed_origins: string[];
}

export interface PolicySummary {
  version: number;
  policy_hash: string;
  security?: SecurityConfigSummary;
  blast_radius: {
    max_writes_per_run: number;
    max_spend_cents_per_run: number;
    max_identical_calls: number;
  };
  upstreams: Record<
    string,
    {
      transport: string;
      endpoint: string;
      auth_header_env?: string;
    }
  >;
  rules: PolicyRule[];
  compensators: Array<{
    tool: string;
    snapshot_tool?: string;
    undo_tool: string;
    snapshot_param_map?: Record<string, string>;
    param_map?: Record<string, string>;
  }>;
}

export interface DiffToken {
  kind: "equal" | "removed" | "added";
  value: string;
}

export interface SchemaDiff {
  changed_fields: string[];
  description_diff: DiffToken[] | null;
  field_diffs: Array<{
    field: string;
    pinned: unknown;
    incoming: unknown;
  }>;
  suspicious_flags: string[];
}

export interface ToolFingerprint {
  server: string;
  tool_name: string;
  sha256: string;
  pinned_at: string;
  approved_by: string;
  schema_snapshot: Record<string, unknown>;
}

export interface SchemaAlertRecord {
  id: string;
  server_name: string;
  tool_name: string;
  alert_type: "RUG_PULL" | "UNPINNED";
  pinned_hash: string | null;
  incoming_hash: string;
  pinned_schema_json: Record<string, unknown> | null;
  incoming_schema_json: Record<string, unknown>;
  diff_json: SchemaDiff;
  status: "BLOCKED" | "APPROVED" | "DISMISSED";
  receipt_id: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface StrippedToolRecord {
  server: string;
  tool_name: string;
  lane: string;
  reason: string;
}

export interface LockfileOverview {
  lockfile_path: string;
  enforcement: "strict" | "warn" | "disabled";
  block_mode: "quarantine_tool" | "block_all";
  strip_l3_from_discovery: boolean;
  status: "LOCKED" | "RUG_PULL_QUARANTINED";
  pinned_tools: ToolFingerprint[];
  tool_lanes: Record<string, string>;
  alerts: SchemaAlertRecord[];
  stripped_l3_tools: StrippedToolRecord[];
  receipts_by_id: Record<string, Receipt>;
}

export interface DemoStateSnapshot {
  customers: Array<{
    id: string;
    name: string;
    email: string;
    tier: string;
    plan_cents: number;
    balance_cents: number;
    updated_at: string;
  }>;
  tickets: Array<{
    ticket_id: string;
    customer_id: string;
    subject: string;
    priority: string;
    status: string;
    created_at: string;
  }>;
  refunds: Array<{
    refund_id: string;
    charge_id: string;
    amount_cents: number;
    reason: string;
    status: string;
    created_at: string;
  }>;
}
