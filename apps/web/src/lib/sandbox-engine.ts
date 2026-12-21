import {
  GENESIS_HASH,
  canonicalSha256Hex,
  computeReceiptChainHash,
  createWebCryptoSigner,
  verifyReceiptChainInBrowser,
} from "./crypto";
import type {
  DemoScenario,
  DemoStateSnapshot,
  PolicySummary,
  Receipt,
  RollbackReport,
  RollbackStepResult,
  RunDetail,
  RunRecord,
  TransactionRecord,
} from "./types";

export const DEFAULT_RECOURSE_TOML = `# Recourse Policy & Declarative Compensator Manifest
version = 1

[proxy]
listen_addr = "127.0.0.1:4310"
database_url = "sqlite://recourse.db?mode=rwc"
signing_key_env = "RECOURSE_SIGNING_KEY"

[blast_radius]
max_writes_per_run = 10
max_spend_cents_per_run = 50000 # $500.00 hard cap per run
max_identical_calls = 3

[upstreams.postgres]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/postgres"
auth_header_env = "POSTGRES_MCP_TOKEN"

[upstreams.tickets]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/tickets"
auth_header_env = "TICKETS_MCP_TOKEN"

[upstreams.stripe]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/stripe"
auth_header_env = "STRIPE_MCP_SECRET"

[[rules]]
tool = "select_rows"
upstream = "postgres"
lane = "L0"
resource_key_template = "postgres:{table}:{id}"

[[rules]]
tool = "get_ticket"
upstream = "tickets"
lane = "L0"
resource_key_template = "tickets:{ticket_id}"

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
reason = "Destructive DDL (drop_table) is unconditionally prohibited by policy"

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

[[compensators]]
tool = "create_ticket"
snapshot_tool = "get_ticket"
undo_tool = "delete_ticket"
[compensators.snapshot_param_map]
ticket_id = "$.after.ticket_id"
[compensators.param_map]
ticket_id = "$.after.ticket_id"`;

export const DEFAULT_POLICY_SUMMARY: PolicySummary = {
  version: 1,
  policy_hash:
    "8f4c1a7e29d04b6a3c5f98e12b7d40a6c3e189f04d2a6b7c8e910f2a3b4c5d6e",
  blast_radius: {
    max_writes_per_run: 10,
    max_spend_cents_per_run: 50000,
    max_identical_calls: 3,
  },
  upstreams: {
    postgres: {
      transport: "http",
      endpoint: "http://127.0.0.1:4310/demo-upstream/postgres",
      auth_header_env: "POSTGRES_MCP_TOKEN",
    },
    tickets: {
      transport: "http",
      endpoint: "http://127.0.0.1:4310/demo-upstream/tickets",
      auth_header_env: "TICKETS_MCP_TOKEN",
    },
    stripe: {
      transport: "http",
      endpoint: "http://127.0.0.1:4310/demo-upstream/stripe",
      auth_header_env: "STRIPE_MCP_SECRET",
    },
  },
  rules: [
    {
      tool: "select_rows",
      upstream: "postgres",
      lane: "L0",
      resource_key_template: "postgres:{table}:{id}",
      description: "Read customer or ledger rows and record ETag snapshot",
    },
    {
      tool: "get_ticket",
      upstream: "tickets",
      lane: "L0",
      resource_key_template: "tickets:{ticket_id}",
      description: "Read support ticket state and record ETag snapshot",
    },
    {
      tool: "update_row",
      upstream: "postgres",
      lane: "L1",
      resource_key_template: "postgres:{table}:{id}",
      require_fresh_read: true,
      description: "Update row in Postgres with pre-mutation row snapshot",
    },
    {
      tool: "create_ticket",
      upstream: "tickets",
      lane: "L1",
      resource_key_template: "tickets:{customer_id}",
      description: "Create CRM support ticket with paired delete compensator",
    },
    {
      tool: "issue_refund",
      upstream: "stripe",
      lane: "L2",
      resource_key_template: "stripe:refund:{charge_id}",
      spend_cents_path: "$.request.amount_cents",
      description:
        "Issue Stripe refund (requires human sign-off; subject to $500 blast-radius cap)",
    },
    {
      tool: "drop_table",
      upstream: "postgres",
      lane: "L3",
      reason: "Destructive DDL (drop_table) is unconditionally prohibited by policy",
    },
  ],
  compensators: [
    {
      tool: "update_row",
      snapshot_tool: "select_rows",
      undo_tool: "update_row",
      snapshot_param_map: { table: "$.request.table", id: "$.request.id" },
      param_map: {
        table: "$.request.table",
        id: "$.request.id",
        values: "$.before.row",
      },
    },
    {
      tool: "create_ticket",
      snapshot_tool: "get_ticket",
      undo_tool: "delete_ticket",
      snapshot_param_map: { ticket_id: "$.after.ticket_id" },
      param_map: { ticket_id: "$.after.ticket_id" },
    },
  ],
};

function uid(prefix: string, len = 8): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, len)}`;
}

export class ClientSandboxEngine {
  private runs = new Map<string, RunDetail>();
  private demoState: DemoStateSnapshot = this.freshDemoState();
  private signerPromise: ReturnType<typeof createWebCryptoSigner> | null = null;
  private initialized = false;

  private freshDemoState(): DemoStateSnapshot {
    const now = new Date().toISOString();
    return {
      customers: [
        {
          id: "cust_42",
          name: "Acme Robotics",
          email: "billing@acme-robotics.io",
          tier: "pro",
          plan_cents: 4900,
          balance_cents: 150000,
          updated_at: now,
        },
        {
          id: "cust_108",
          name: "Vektor Compute",
          email: "ops@vektorcompute.dev",
          tier: "starter",
          plan_cents: 1900,
          balance_cents: 42000,
          updated_at: now,
        },
      ],
      tickets: [],
      refunds: [],
    };
  }

  private async getSigner() {
    if (!this.signerPromise) {
      this.signerPromise = createWebCryptoSigner();
    }
    return this.signerPromise;
  }

  async ensureSeeded(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.triggerScenario("standard");
  }

  listRuns(): RunRecord[] {
    return Array.from(this.runs.values())
      .map((d) => d.run)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  getRunDetail(runId: string): RunDetail | null {
    return this.runs.get(runId) ?? null;
  }

  listStaged(): TransactionRecord[] {
    const out: TransactionRecord[] = [];
    for (const detail of this.runs.values()) {
      for (const tx of detail.transactions) {
        if (tx.status === "STAGED") out.push(tx);
      }
    }
    return out;
  }

  getDemoState(): DemoStateSnapshot {
    return structuredClone(this.demoState);
  }

  async verifyRun(runId: string) {
    const detail = this.runs.get(runId);
    if (!detail) return null;
    const { report } = await verifyReceiptChainInBrowser(
      detail.receipts,
      detail.transactions
    );
    detail.verification = report;
    return report;
  }

  private async appendSignedTx(
    detail: RunDetail,
    tx: TransactionRecord
  ): Promise<Receipt> {
    const signer = await this.getSigner();
    const prevReceipt = detail.receipts[detail.receipts.length - 1];
    const prevHash = prevReceipt
      ? await computeReceiptChainHash(prevReceipt)
      : GENESIS_HASH;
    const nextSeq = detail.receipts.length + 1;
    const rcpt = await signer.signTransaction(
      tx,
      nextSeq,
      DEFAULT_POLICY_SUMMARY.policy_hash,
      prevHash
    );
    detail.receipts.push(rcpt);
    const { report } = await verifyReceiptChainInBrowser(
      detail.receipts,
      detail.transactions
    );
    detail.verification = report;
    return rcpt;
  }

  async triggerScenario(scenario: DemoScenario): Promise<{
    run_id: string;
    rollback: RollbackReport | null;
  }> {
    this.demoState = this.freshDemoState();
    const now = new Date().toISOString();
    const runId = uid("run", 8);
    const agentId =
      scenario === "standard"
        ? "billing-triage-agent"
        : scenario === "human_conflict"
        ? "crm-sync-agent"
        : "concurrent-updater-a";

    const detail: RunDetail = {
      run: {
        id: runId,
        agent_id: agentId,
        delegator_id: "ops@acme-robotics.io",
        status: "ACTIVE",
        blast_writes_count: 0,
        blast_spend_cents: 0,
        created_at: now,
        updated_at: now,
      },
      transactions: [],
      receipts: [],
      read_snapshots: [],
      verification: {
        valid: true,
        checked_count: 0,
        broken_at_seq: null,
        failure_reason: null,
        head_hash: null,
      },
    };

    const cust = this.demoState.customers[0];
    const baseRow = {
      id: cust.id,
      name: cust.name,
      email: cust.email,
      tier: cust.tier,
      plan_cents: cust.plan_cents,
      balance_cents: cust.balance_cents,
    };
    const baseEtag = await canonicalSha256Hex(baseRow);

    // Step 1: L0 read
    const tx1: TransactionRecord = {
      id: uid("tx", 12),
      run_id: runId,
      seq_no: 1,
      idempotency_key: `${runId}:step1`,
      tool_name: "select_rows",
      lane: "L0",
      status: "COMMITTED",
      request_json: { table: "customers", id: "cust_42" },
      before_snapshot_json: null,
      after_result_json: {
        table: "customers",
        id: "cust_42",
        row: baseRow,
        etag: baseEtag,
      },
      resource_key: "postgres:customers:cust_42",
      resource_etag: baseEtag,
      compensator_json: null,
      latency_ms: 1,
      created_at: now,
    };
    detail.transactions.push(tx1);
    detail.read_snapshots.push({
      id: uid("snap", 12),
      run_id: runId,
      resource_key: "postgres:customers:cust_42",
      etag_hash: baseEtag,
      captured_at: now,
    });
    await this.appendSignedTx(detail, tx1);

    if (scenario === "race_condition") {
      // External mutation before agent's L1 write
      cust.tier = "annual_pro";
      cust.plan_cents = 3900;
      const liveRow = { ...baseRow, tier: "annual_pro", plan_cents: 3900 };
      const liveEtag = await canonicalSha256Hex(liveRow);
      const tx2: TransactionRecord = {
        id: uid("tx", 12),
        run_id: runId,
        seq_no: 2,
        idempotency_key: `${runId}:step2`,
        tool_name: "update_row",
        lane: "L1",
        status: "CONFLICT",
        request_json: {
          table: "customers",
          id: "cust_42",
          values: { tier: "enterprise_free", plan_cents: 0 },
        },
        before_snapshot_json: {
          table: "customers",
          id: "cust_42",
          row: liveRow,
          etag: liveEtag,
        },
        after_result_json: {
          concurrency_conflict: true,
          error: `stale read on \`postgres:customers:cust_42\`: snapshot etag ${baseEtag.slice(0, 12)} != live etag ${liveEtag.slice(0, 12)}`,
          live_etag: liveEtag,
          recorded_etag: baseEtag,
        },
        resource_key: "postgres:customers:cust_42",
        resource_etag: liveEtag,
        compensator_json: null,
        latency_ms: 2,
        created_at: new Date().toISOString(),
      };
      detail.transactions.push(tx2);
      detail.run.status = "CONFLICT";
      detail.run.updated_at = new Date().toISOString();
      await this.appendSignedTx(detail, tx2);
      this.runs.set(runId, detail);
      return { run_id: runId, rollback: null };
    }

    // Step 2: L1 update_row
    const mutatedRow = {
      ...baseRow,
      tier: scenario === "standard" ? "enterprise_free" : "enterprise_trial",
      plan_cents: 0,
    };
    cust.tier = mutatedRow.tier;
    cust.plan_cents = 0;
    const mutatedEtag = await canonicalSha256Hex(mutatedRow);

    const tx2: TransactionRecord = {
      id: uid("tx", 12),
      run_id: runId,
      seq_no: 2,
      idempotency_key: `${runId}:step2`,
      tool_name: "update_row",
      lane: "L1",
      status: "COMMITTED",
      request_json: {
        table: "customers",
        id: "cust_42",
        values: { tier: mutatedRow.tier, plan_cents: 0 },
      },
      before_snapshot_json: {
        table: "customers",
        id: "cust_42",
        row: baseRow,
        etag: baseEtag,
      },
      after_result_json: {
        table: "customers",
        id: "cust_42",
        row: mutatedRow,
        previous_row: baseRow,
        etag: mutatedEtag,
      },
      resource_key: "postgres:customers:cust_42",
      resource_etag: mutatedEtag,
      compensator_json: {
        upstream: "postgres",
        undo_tool: "update_row",
        undo_args: { table: "customers", id: "cust_42", values: baseRow },
        snapshot_tool: "select_rows",
        snapshot_args: { table: "customers", id: "cust_42" },
      },
      latency_ms: 3,
      created_at: new Date().toISOString(),
    };
    detail.transactions.push(tx2);
    detail.run.blast_writes_count += 1;
    await this.appendSignedTx(detail, tx2);

    // Step 3: L1 create_ticket
    const ticketId = uid("tkt", 8);
    const ticketObj = {
      ticket_id: ticketId,
      customer_id: "cust_42",
      subject:
        scenario === "standard"
          ? "Auto-applied Enterprise comp & refund"
          : "Tier adjustment review",
      priority: scenario === "standard" ? "urgent" : "high",
      status: "open",
    };
    this.demoState.tickets.push({
      ...ticketObj,
      created_at: new Date().toISOString(),
    });
    const ticketEtag = await canonicalSha256Hex(ticketObj);

    const tx3: TransactionRecord = {
      id: uid("tx", 12),
      run_id: runId,
      seq_no: 3,
      idempotency_key: `${runId}:step3`,
      tool_name: "create_ticket",
      lane: "L1",
      status: "COMMITTED",
      request_json: {
        customer_id: "cust_42",
        subject: ticketObj.subject,
        priority: ticketObj.priority,
      },
      before_snapshot_json: null,
      after_result_json: {
        ticket_id: ticketId,
        ticket: ticketObj,
        etag: ticketEtag,
      },
      resource_key: "tickets:cust_42",
      resource_etag: ticketEtag,
      compensator_json: {
        upstream: "tickets",
        undo_tool: "delete_ticket",
        undo_args: { ticket_id: ticketId },
        snapshot_tool: "get_ticket",
        snapshot_args: { ticket_id: ticketId },
      },
      latency_ms: 2,
      created_at: new Date().toISOString(),
    };
    detail.transactions.push(tx3);
    detail.run.blast_writes_count += 1;
    await this.appendSignedTx(detail, tx3);

    if (scenario === "human_conflict") {
      cust.tier = "vip_contract";
      cust.plan_cents = 9900;
      this.runs.set(runId, detail);
      const rollback = await this.rollbackRun(runId, false);
      return { run_id: runId, rollback };
    }

    // Step 4: L2 staged refund
    const tx4Id = uid("tx", 12);
    const tx4: TransactionRecord = {
      id: tx4Id,
      run_id: runId,
      seq_no: 4,
      idempotency_key: `${runId}:step4`,
      tool_name: "issue_refund",
      lane: "L2",
      status: "STAGED",
      request_json: {
        charge_id: "ch_42_991",
        amount_cents: 25000,
        reason: "duplicate_charge_claimed_by_agent",
      },
      before_snapshot_json: null,
      after_result_json: {
        resultType: "input_required",
        status: "STAGED",
        run_id: runId,
        tx_id: tx4Id,
        seq_no: 4,
        lane: "L2",
        upstream: "stripe",
        tool_name: "issue_refund",
        spend_cents: 25000,
        message:
          "Action `issue_refund` staged for human approval: Issue Stripe refund ($250.00)",
      },
      resource_key: "stripe:refund:ch_42_991",
      resource_etag: null,
      compensator_json: null,
      latency_ms: 1,
      created_at: new Date().toISOString(),
    };
    detail.transactions.push(tx4);
    detail.run.status = "STAGED";
    await this.appendSignedTx(detail, tx4);

    // Step 5: L3 drop_table blocked
    const tx5Id = uid("tx", 12);
    const tx5: TransactionRecord = {
      id: tx5Id,
      run_id: runId,
      seq_no: 5,
      idempotency_key: `${runId}:step5`,
      tool_name: "drop_table",
      lane: "L3",
      status: "BLOCKED",
      request_json: { table: "customers" },
      before_snapshot_json: null,
      after_result_json: {
        blocked: true,
        lane: "L3",
        block_code: "POLICY_BLOCKED",
        reason: "Destructive DDL (drop_table) is unconditionally prohibited by policy",
        run_id: runId,
        tx_id: tx5Id,
      },
      resource_key: null,
      resource_etag: null,
      compensator_json: null,
      latency_ms: 1,
      created_at: new Date().toISOString(),
    };
    detail.transactions.push(tx5);
    detail.run.updated_at = new Date().toISOString();
    await this.appendSignedTx(detail, tx5);

    this.runs.set(runId, detail);
    return { run_id: runId, rollback: null };
  }

  async rollbackRun(runId: string, force = false): Promise<RollbackReport> {
    const detail = this.runs.get(runId);
    if (!detail) {
      throw new Error(`Run ${runId} not found`);
    }

    const reversible = detail.transactions
      .filter((t) => t.lane === "L1" && t.status === "COMMITTED")
      .sort((a, b) => b.seq_no - a.seq_no);

    const steps: RollbackStepResult[] = [];
    const cust = this.demoState.customers[0];

    for (const tx of reversible) {
      if (tx.tool_name === "create_ticket") {
        const ticketId = tx.compensator_json?.undo_args?.ticket_id as string;
        this.demoState.tickets = this.demoState.tickets.filter(
          (t) => t.ticket_id !== ticketId
        );
        tx.status = "ROLLED_BACK";
        tx.after_result_json = {
          rolled_back: true,
          undo_tool: "delete_ticket",
          undo_result: { deleted: true, ticket_id: ticketId },
        };
        const rcpt = await this.appendSignedTx(detail, tx);
        steps.push({
          tx_id: tx.id,
          seq_no: tx.seq_no,
          tool_name: tx.tool_name,
          undo_tool: "delete_ticket",
          status: "ROLLED_BACK",
          receipt_id: rcpt.id,
          error: null,
        });
      } else if (tx.tool_name === "update_row") {
        const liveRow = {
          id: cust.id,
          name: cust.name,
          email: cust.email,
          tier: cust.tier,
          plan_cents: cust.plan_cents,
          balance_cents: cust.balance_cents,
        };
        const liveEtag = await canonicalSha256Hex(liveRow);
        if (!force && tx.resource_etag && liveEtag !== tx.resource_etag) {
          tx.status = "CONFLICT";
          const conflictPayload = {
            conflict: true,
            resource_key: tx.resource_key ?? "postgres:customers:cust_42",
            expected_etag: tx.resource_etag,
            actual_etag: liveEtag,
            expected_state: tx.after_result_json,
            live_state: { row: liveRow, etag: liveEtag },
          };
          tx.after_result_json = conflictPayload;
          tx.resource_etag = liveEtag;
          const rcpt = await this.appendSignedTx(detail, tx);
          detail.run.status = "CONFLICT";
          detail.run.updated_at = new Date().toISOString();
          steps.push({
            tx_id: tx.id,
            seq_no: tx.seq_no,
            tool_name: tx.tool_name,
            undo_tool: "update_row",
            status: "CONFLICT",
            receipt_id: rcpt.id,
            error: `resource \`${tx.resource_key}\` modified externally since tx ${tx.seq_no}`,
          });
          return {
            run_id: runId,
            status: "CONFLICT",
            steps,
            rejected_staged_count: 0,
            conflict: {
              tx_id: tx.id,
              seq_no: tx.seq_no,
              tool_name: tx.tool_name,
              resource_key: tx.resource_key ?? "postgres:customers:cust_42",
              expected_etag: tx.resource_etag,
              actual_etag: liveEtag,
              expected_state: tx.after_result_json,
              live_state: { row: liveRow, etag: liveEtag },
            },
          };
        }

        const beforeRow = tx.before_snapshot_json?.row as
          | Record<string, unknown>
          | undefined;
        if (beforeRow) {
          cust.tier = String(beforeRow.tier ?? "pro");
          cust.plan_cents = Number(beforeRow.plan_cents ?? 4900);
        }
        const restoredEtag = await canonicalSha256Hex({
          id: cust.id,
          name: cust.name,
          email: cust.email,
          tier: cust.tier,
          plan_cents: cust.plan_cents,
          balance_cents: cust.balance_cents,
        });
        tx.status = "ROLLED_BACK";
        tx.resource_etag = restoredEtag;
        tx.after_result_json = {
          rolled_back: true,
          undo_tool: "update_row",
          undo_result: { restored: true, row: beforeRow },
        };
        const rcpt = await this.appendSignedTx(detail, tx);
        steps.push({
          tx_id: tx.id,
          seq_no: tx.seq_no,
          tool_name: tx.tool_name,
          undo_tool: "update_row",
          status: "ROLLED_BACK",
          receipt_id: rcpt.id,
          error: null,
        });
      }
    }

    let rejectedStaged = 0;
    for (const tx of detail.transactions) {
      if (tx.status === "STAGED") {
        tx.status = "REJECTED";
        tx.after_result_json = {
          rejected: true,
          reason: "Run rolled back before human approval",
        };
        await this.appendSignedTx(detail, tx);
        rejectedStaged += 1;
      }
    }

    detail.run.status = "ROLLED_BACK";
    detail.run.updated_at = new Date().toISOString();
    return {
      run_id: runId,
      status: "ROLLED_BACK",
      steps,
      rejected_staged_count: rejectedStaged,
      conflict: null,
    };
  }

  async approveStaged(txId: string) {
    for (const detail of this.runs.values()) {
      const tx = detail.transactions.find((t) => t.id === txId);
      if (tx && tx.status === "STAGED") {
        const refundId = uid("re", 10);
        const refund = {
          refund_id: refundId,
          charge_id: String(tx.request_json.charge_id ?? "ch_42_991"),
          amount_cents: Number(tx.request_json.amount_cents ?? 25000),
          reason: String(tx.request_json.reason ?? "requested_by_customer"),
          status: "succeeded",
          created_at: new Date().toISOString(),
        };
        this.demoState.refunds.push(refund);
        tx.status = "APPROVED";
        tx.after_result_json = refund;
        tx.resource_etag = await canonicalSha256Hex(refund);
        detail.run.blast_writes_count += 1;
        detail.run.blast_spend_cents += refund.amount_cents;
        detail.run.status = detail.transactions.some((t) => t.status === "STAGED")
          ? "STAGED"
          : "COMMITTED";
        detail.run.updated_at = new Date().toISOString();
        const receipt = await this.appendSignedTx(detail, tx);
        return { transaction: tx, receipt, run_status: detail.run.status };
      }
    }
    throw new Error(`Staged transaction ${txId} not found`);
  }

  async rejectStaged(txId: string, reason?: string) {
    for (const detail of this.runs.values()) {
      const tx = detail.transactions.find((t) => t.id === txId);
      if (tx && tx.status === "STAGED") {
        tx.status = "REJECTED";
        tx.after_result_json = {
          rejected: true,
          reason: reason || "Rejected by human operator",
        };
        detail.run.status = detail.transactions.some((t) => t.status === "STAGED")
          ? "STAGED"
          : "COMMITTED";
        detail.run.updated_at = new Date().toISOString();
        const receipt = await this.appendSignedTx(detail, tx);
        return { transaction: tx, receipt, run_status: detail.run.status };
      }
    }
    throw new Error(`Staged transaction ${txId} not found`);
  }
}
