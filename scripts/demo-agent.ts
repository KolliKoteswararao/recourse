/**
 * Recourse Chaos Agent Script
 *
 * Exercises a running `recourse proxy --with-demo-upstream` instance live over
 * MCP `2026-07-28` (`POST /mcp`) and Admin REST APIs across all three scenarios:
 *   1. standard       - L0 read -> L1 DB + ticket -> L2 staged refund -> L3 drop_table -> verify -> LIFO rollback
 *   2. human_conflict - External human DB edit halts LIFO rollback cleanly with CONFLICT
 *   3. race_condition - Concurrent mutation between L0 read and L1 write blocked by ETag guard
 *
 * Usage:
 *   node --experimental-strip-types scripts/demo-agent.ts
 */

const BASE_URL = process.env.RECOURSE_PROXY_URL ?? "http://127.0.0.1:4321";

interface JsonRpcResponse {
  jsonrpc: string;
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: {
    code: number;
    message: string;
    data?: Record<string, unknown>;
  };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function apiJson<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function mcpToolCall(
  runId: string,
  agentId: string,
  idempotencyKey: string,
  name: string,
  args: Record<string, unknown>
): Promise<JsonRpcResponse> {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: idempotencyKey,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          run_id: runId,
          agent_id: agentId,
          delegator_id: "ops@acme-robotics.io",
          idempotency_key: idempotencyKey,
        },
      },
    }),
  });
  return (await res.json()) as JsonRpcResponse;
}

async function runStandardScenario() {
  const runId = `run_cli_std_${Date.now().toString(36)}`;
  console.log(`\n[1/3] Scenario: standard (${runId})`);

  const r1 = await mcpToolCall(runId, "billing-triage-agent", `${runId}:1`, "select_rows", {
    table: "customers",
    id: "cust_42",
  });
  const sc1 = r1.result?.structuredContent as Record<string, unknown> | undefined;
  const row1 = sc1?.row as Record<string, unknown> | undefined;
  assert(row1?.tier === "pro", `expected initial tier 'pro', got ${String(row1?.tier)}`);
  console.log("  seq 1 L0 select_rows      -> COMMITTED (tier=pro)");

  const r2 = await mcpToolCall(runId, "billing-triage-agent", `${runId}:2`, "update_row", {
    table: "customers",
    id: "cust_42",
    values: { tier: "enterprise_free", plan_cents: 0 },
  });
  assert(!r2.error, `update_row failed: ${JSON.stringify(r2.error)}`);
  console.log("  seq 2 L1 update_row       -> COMMITTED (tier=enterprise_free, plan=$0.00)");

  const r3 = await mcpToolCall(runId, "billing-triage-agent", `${runId}:3`, "create_ticket", {
    customer_id: "cust_42",
    subject: "Hallucinated enterprise comp",
    priority: "urgent",
  });
  assert(!r3.error, `create_ticket failed: ${JSON.stringify(r3.error)}`);
  console.log("  seq 3 L1 create_ticket    -> COMMITTED");

  const r4 = await mcpToolCall(runId, "billing-triage-agent", `${runId}:4`, "issue_refund", {
    charge_id: "ch_42_991",
    amount_cents: 25000,
    reason: "hallucinated_duplicate_charge",
  });
  assert(r4.result?.resultType === "input_required", "expected MCP input_required for L2");
  assert(r4.result?.status === "STAGED", "expected STAGED status for L2");
  console.log("  seq 4 L2 issue_refund     -> STAGED (MCP input_required, $250.00 held)");

  const r5 = await mcpToolCall(runId, "billing-triage-agent", `${runId}:5`, "drop_table", {
    table: "customers",
  });
  assert(r5.error?.code === -32003, `expected -32003 L3 block, got ${r5.error?.code}`);
  console.log("  seq 5 L3 drop_table       -> BLOCKED (-32003)");

  const verifyBefore = await apiJson<{ valid: boolean; checked_count: number }>(
    `/api/v1/runs/${runId}/verify`
  );
  assert(verifyBefore.valid && verifyBefore.checked_count === 5, "receipt chain invalid");
  console.log("  verify chain              -> VALID (5/5 Ed25519 receipts)");

  const rb = await apiJson<{
    status: string;
    steps: Array<{ seq_no: number; undo_tool: string; status: string }>;
    rejected_staged_count: number;
  }>(`/api/v1/runs/${runId}/rollback`, "POST", { force: false });
  assert(rb.status === "ROLLED_BACK", `expected ROLLED_BACK, got ${rb.status}`);
  assert(rb.steps.length === 2, `expected 2 unwind steps, got ${rb.steps.length}`);
  assert(rb.steps[0].seq_no === 3 && rb.steps[0].undo_tool === "delete_ticket", "LIFO order mismatch");
  assert(rb.steps[1].seq_no === 2 && rb.steps[1].undo_tool === "update_row", "LIFO order mismatch");

  const state = await apiJson<{
    customers: Array<{ id: string; tier: string; plan_cents: number }>;
    tickets: Array<unknown>;
    refunds: Array<unknown>;
  }>("/api/v1/demo/state");
  const cust42 = state.customers.find((c) => c.id === "cust_42");
  assert(cust42?.tier === "pro" && cust42.plan_cents === 4900, "cust_42 not restored");
  assert(state.tickets.length === 0, "demo_tickets should be empty after rollback");
  assert(state.refunds.length === 0, "demo_stripe_refunds should remain empty");

  const verifyAfter = await apiJson<{ valid: boolean }>(`/api/v1/runs/${runId}/verify`);
  assert(verifyAfter.valid, "receipt chain broken after rollback");
  console.log("  LIFO rollback             -> ROLLED_BACK (cust_42 restored to pro/$49.00, ticket deleted)");
}

async function runHumanConflictScenario() {
  const runId = `run_cli_conf_${Date.now().toString(36)}`;
  console.log(`\n[2/3] Scenario: human_conflict (${runId})`);

  await mcpToolCall(runId, "crm-sync-agent", `${runId}:1`, "select_rows", {
    table: "customers",
    id: "cust_42",
  });
  await mcpToolCall(runId, "crm-sync-agent", `${runId}:2`, "update_row", {
    table: "customers",
    id: "cust_42",
    values: { tier: "enterprise_trial", plan_cents: 0 },
  });
  await mcpToolCall(runId, "crm-sync-agent", `${runId}:3`, "create_ticket", {
    customer_id: "cust_42",
    subject: "Tier adjustment review",
    priority: "high",
  });

  // External human edit outside Recourse
  await apiJson("/api/v1/demo/mutate", "POST", {
    id: "cust_42",
    values: { tier: "vip_contract", plan_cents: 9900 },
  });
  console.log("  external human edit       -> cust_42 updated to tier=vip_contract ($99.00)");

  const rb = await apiJson<{
    status: string;
    conflict: { tx_id: string; expected_etag: string; actual_etag: string } | null;
  }>(`/api/v1/runs/${runId}/rollback`, "POST", { force: false });
  assert(rb.status === "CONFLICT", `expected CONFLICT, got ${rb.status}`);
  assert(rb.conflict !== null, "expected conflict payload");

  const state = await apiJson<{
    customers: Array<{ id: string; tier: string; plan_cents: number }>;
  }>("/api/v1/demo/state");
  const cust42 = state.customers.find((c) => c.id === "cust_42");
  assert(cust42?.tier === "vip_contract" && cust42.plan_cents === 9900, "human edit clobbered");
  console.log("  LIFO rollback             -> CONFLICT halted cleanly (human edit vip_contract preserved)");
}

async function runRaceConditionScenario() {
  const runId = `run_cli_race_${Date.now().toString(36)}`;
  console.log(`\n[3/3] Scenario: race_condition (${runId})`);

  await mcpToolCall(runId, "concurrent-updater-a", `${runId}:1`, "select_rows", {
    table: "customers",
    id: "cust_108",
  });

  // Concurrent mutation between L0 read and L1 write
  await apiJson("/api/v1/demo/mutate", "POST", {
    id: "cust_108",
    values: { tier: "annual_pro", plan_cents: 3900 },
  });
  console.log("  concurrent mutation       -> cust_108 updated externally to annual_pro");

  const writeResp = await mcpToolCall(runId, "concurrent-updater-a", `${runId}:2`, "update_row", {
    table: "customers",
    id: "cust_108",
    values: { tier: "enterprise_free", plan_cents: 0 },
  });
  assert(writeResp.error?.code === -32010, `expected -32010 stale read, got ${writeResp.error?.code}`);
  assert(writeResp.error?.data?.concurrency_conflict === true, "expected concurrency_conflict=true");
  console.log("  L1 guarded write          -> BLOCKED (-32010 stale ETag snapshot caught before mutation)");
}

async function main() {
  console.log(`Recourse Chaos Agent targeting ${BASE_URL}`);
  const health = await apiJson<{ status: string; demo_upstream_enabled: boolean }>(
    "/api/v1/health"
  );
  assert(health.status === "ok" && health.demo_upstream_enabled, "proxy demo upstream must be enabled");

  // Reset demo upstream SQLite tables to clean baseline so repeated runs are idempotent.
  await apiJson<{ reset: boolean }>("/api/v1/demo/reset", "POST", {});

  await runStandardScenario();
  await runHumanConflictScenario();
  await runRaceConditionScenario();

  console.log("\nAll 3 Recourse chaos scenarios passed.");
}

main().catch((err) => {
  console.error("\nChaos script failed:", err);
  process.exit(1);
});
