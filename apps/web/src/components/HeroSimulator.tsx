"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  AlertTriangle,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { ClientSandboxEngine } from "@/lib/sandbox-engine";
import type {
  DemoStateSnapshot,
  Lane,
  LockfileOverview,
  RunDetail,
  SchemaAlertRecord,
  TransactionRecord,
} from "@/lib/types";
import { LaneBadge, StatusBadge } from "./StatusPill";

const MECHANICAL_EASE: [number, number, number, number] = [0.2, 0, 0, 1];
const DISABLED_BTN_CLS = "disabled:cursor-not-allowed disabled:opacity-40";

type WorkbenchTab = "execution" | "rug_pull";

export function HeroSimulator() {
  const engineRef = useRef<ClientSandboxEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new ClientSandboxEngine();
  }

  const [activeTab, setActiveTab] = useState<WorkbenchTab>("execution");
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [demoState, setDemoState] = useState<DemoStateSnapshot | null>(null);
  const [lockOverview, setLockOverview] = useState<LockfileOverview | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [humanConflictInjected, setHumanConflictInjected] = useState(false);
  const [rugPullAlert, setRugPullAlert] = useState<SchemaAlertRecord | null>(null);
  const [rugPullReceiptSig, setRugPullReceiptSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [lifoFlashingSeqs, setLifoFlashingSeqs] = useState<number[]>([]);
  const [mobilePane, setMobilePane] = useState<"steps" | "diff">("steps");
  const [statusPill, setStatusPill] = useState<{
    tone: "emerald" | "amber" | "crimson";
    text: string;
  } | null>(null);
  const [phaseNote, setPhaseNote] = useState<string>(
    "1. Simulate Agent Failure → 2. Inspect diff → 3. Execute LIFO Rollback."
  );

  const flashStatus = (tone: "emerald" | "amber" | "crimson", text: string) => {
    setStatusPill({ tone, text });
  };

  const syncFromEngine = (runId: string) => {
    const sb = engineRef.current!;
    const d = sb.getRunDetail(runId);
    setDetail(d ? structuredClone(d) : null);
    setDemoState(sb.getDemoState());
    if (d && d.transactions.length > 0) {
      setSelectedTxId((prev) =>
        prev && d.transactions.some((t) => t.id === prev)
          ? prev
          : d.transactions[1]?.id ?? d.transactions[0].id
      );
    }
  };

  useEffect(() => {
    let active = true;
    async function seed() {
      try {
        const sb = engineRef.current!;
        await sb.ensureSeeded();
        const overview = await sb.getLockfileOverview();
        const runs = sb.listRuns();
        if (active) {
          setLockOverview(overview);
          if (runs[0]) {
            syncFromEngine(runs[0].id);
            setPhaseNote(
              "Step 1 ready: L2 refund ($250.00) held at approval gate. Inspect diff or click Execute LIFO Rollback."
            );
          }
        }
      } catch (err) {
        if (active) {
          setInitError(
            err instanceof Error ? err.message : "Sandbox initialization failed"
          );
        }
      }
    }
    void seed();
    return () => {
      active = false;
    };
  }, []);

  const handleSelectTab = (tab: WorkbenchTab) => {
    setActiveTab(tab);
    if (tab === "rug_pull") {
      if (rugPullAlert) {
        setPhaseNote(
          "RUG_PULL_DETECTED on tickets/create_ticket: quarantined before entering LLM context."
        );
      } else {
        setPhaseNote(
          "recourse.lock verified. Click Trigger Poisoned Tool to simulate an upstream description mutation."
        );
      }
    } else if (humanConflictInjected) {
      setPhaseNote(
        "Human edit injected on cust_42 (tier='vip_contract', plan_cents=9900). LIFO rollback will halt at CONFLICT."
      );
    } else {
      setPhaseNote(
        detail
          ? "Inspect the diff or click Execute LIFO Rollback to unwind L1 mutations."
          : "Click Simulate Agent Failure to run a 4-step sequence across Postgres, Tickets, and Stripe."
      );
    }
  };

  const handleSimulateFailure = async () => {
    setBusy(true);
    setActiveTab("execution");
    setHumanConflictInjected(false);
    setLifoFlashingSeqs([]);
    try {
      const sb = engineRef.current!;
      const res = await sb.triggerScenario("standard");
      syncFromEngine(res.run_id);
      setPhaseNote(
        "4-step sequence recorded: L0 read → L1 DB tier mutation → L1 ticket → L2 refund staged (L3 drop_table blocked)."
      );
      flashStatus("amber", "Simulated 4 steps · L2 refund staged");
    } finally {
      setBusy(false);
    }
  };

  const handleTestRugPull = async () => {
    setBusy(true);
    setActiveTab("rug_pull");
    setHumanConflictInjected(false);
    try {
      const sb = engineRef.current!;
      const { alert } = await sb.triggerRugPullAlert();
      const overview = await sb.getLockfileOverview();
      const receipt = alert.receipt_id
        ? overview.receipts_by_id[alert.receipt_id] ?? null
        : null;
      setLockOverview(overview);
      setRugPullAlert(alert);
      setRugPullReceiptSig(receipt?.signature_ed25519 ?? null);
      setPhaseNote(
        "RUG_PULL_DETECTED on tickets/create_ticket: quarantined before entering LLM context."
      );
      flashStatus("crimson", "Rug-pull quarantined before LLM saw tools/list");
    } finally {
      setBusy(false);
    }
  };

  const handleResetRugPull = async () => {
    setBusy(true);
    try {
      const sb = engineRef.current!;
      sb.resetLockfile();
      const overview = await sb.getLockfileOverview();
      setLockOverview(overview);
      setRugPullAlert(null);
      setRugPullReceiptSig(null);
      setPhaseNote("Schema lock reset. All pinned tools verified against recourse.lock.");
      flashStatus("emerald", "Lockfile restored · all schemas verified");
    } finally {
      setBusy(false);
    }
  };

  const hasCommittedL1Writes = useMemo(() => {
    if (!detail) return false;
    return detail.transactions.some(
      (t) => t.lane === "L1" && t.status === "COMMITTED"
    );
  }, [detail]);

  const handleInjectHumanConflict = async () => {
    setActiveTab("execution");
    if (!detail || !hasCommittedL1Writes) {
      setBusy(true);
      try {
        const sb = engineRef.current!;
        const res = await sb.triggerScenario("standard");
        syncFromEngine(res.run_id);
        setHumanConflictInjected(true);
        setPhaseNote(
          "Simulation started with human edit injected on cust_42 (tier='vip_contract', plan_cents=9900). Click Execute LIFO Rollback to verify CONFLICT halt."
        );
      } finally {
        setBusy(false);
      }
      return;
    }

    const next = !humanConflictInjected;
    setHumanConflictInjected(next);
    if (next) {
      setPhaseNote(
        "Human edit injected on cust_42 (tier='vip_contract', plan_cents=9900). LIFO rollback will halt at CONFLICT."
      );
    } else {
      setPhaseNote("Human conflict injection cleared.");
    }
  };

  const handleExecuteRollback = async () => {
    if (!detail || (!hasCommittedL1Writes && !humanConflictInjected)) return;
    setBusy(true);
    setActiveTab("execution");
    try {
      const sb = engineRef.current!;
      let runId = detail.run.id;

      if (humanConflictInjected) {
        const res = await sb.triggerScenario("human_conflict");
        runId = res.run_id;
        syncFromEngine(runId);
        setPhaseNote(
          "Halted at seq 2 with CONFLICT: external human edit preserved; ticket at seq 3 unwound."
        );
        flashStatus("amber", "Halted at CONFLICT · human edit preserved");
        return;
      }

      const reversible = detail.transactions
        .filter((t) => t.lane === "L1" && t.status === "COMMITTED")
        .sort((a, b) => b.seq_no - a.seq_no);

      for (const tx of reversible) {
        setLifoFlashingSeqs((prev) => [...prev, tx.seq_no]);
        await new Promise((r) => setTimeout(r, 160));
      }

      await sb.rollbackRun(runId, false);
      syncFromEngine(runId);
      setPhaseNote(
        "LIFO rollback complete: seq 3 ticket deleted, seq 2 cust_42 restored to tier='pro' ($49.00), seq 4 staged refund aborted."
      );
      flashStatus("emerald", "Rolled back L1 writes · cust_42 restored");
      setTimeout(() => setLifoFlashingSeqs([]), 700);
    } finally {
      setBusy(false);
    }
  };

  const visibleTxs = useMemo(() => {
    if (!detail) return [];
    return detail.transactions.slice(0, 4);
  }, [detail]);

  const selectedTx: TransactionRecord | null = useMemo(() => {
    if (!detail) return null;
    return detail.transactions.find((t) => t.id === selectedTxId) ?? null;
  }, [detail, selectedTxId]);

  const selectedReceipt = useMemo(() => {
    if (!detail || !selectedTx) return null;
    const list = detail.receipts.filter((r) => r.tx_id === selectedTx.id);
    return list[list.length - 1] ?? null;
  }, [detail, selectedTx]);

  const canRollback = hasCommittedL1Writes || humanConflictInjected;
  const rollbackDisabled = busy || !canRollback;
  const rollbackTitle = !canRollback
    ? "Run a simulation first to unwind writes"
    : busy
    ? "Action in progress"
    : "Unwind committed L1 writes in reverse (LIFO) order";

  const resetLockDisabled = busy || !rugPullAlert;
  const resetLockTitle = !rugPullAlert
    ? "No active rug-pull alert to reset"
    : busy
    ? "Action in progress"
    : "Restore clean pinned recourse.lock state";

  const customer42 = demoState?.customers.find((c) => c.id === "cust_42");

  return (
    <div className="min-w-0 max-w-full overflow-hidden border-y border-[var(--border-strong)] bg-[var(--bg-surface)] md:rounded-[6px] md:border">
      {/* Row 1: Workbench Telemetry Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 md:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-mono text-[10.5px] font-medium text-[var(--text-primary)] md:text-[11px]">
            LIVE WORKBENCH
            <span className="hidden sm:inline"> · TRANSACTIONAL</span>
          </span>
          <span className="hidden h-3 w-[1px] bg-[var(--border-hairline)] sm:inline-block" />
          {activeTab === "execution" ? (
            detail ? (
              <>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {detail.run.id}
                </span>
                <StatusBadge status={detail.run.status} />
              </>
            ) : (
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                No active run
              </span>
            )
          ) : (
            <>
              <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                recourse.lock
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                  rugPullAlert
                    ? "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#EF4444]"
                    : "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    rugPullAlert ? "bg-[#EF4444]" : "bg-[#10B981]"
                  }`}
                />
                {rugPullAlert ? "RUG PULL QUARANTINED" : "LOCKED · VERIFIED"}
              </span>
            </>
          )}
        </div>

        <span className="hidden items-center gap-1 rounded-[4px] border border-[#10B981]/30 bg-[#10B981]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#10B981] sm:inline-flex">
          <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
          ED25519 SANDBOX READY
        </span>
      </div>

      {/* Mobile Compact 2-Column Action Grid (<md) */}
      <div className="space-y-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 md:hidden">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleSimulateFailure}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[4px] border border-[var(--focus-ring)] bg-[var(--text-primary)] px-2.5 py-2 text-[12px] font-medium text-[var(--bg-canvas)] ${DISABLED_BTN_CLS}`}
          >
            <Play className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            Simulate
          </button>

          <button
            type="button"
            disabled={rollbackDisabled}
            onClick={handleExecuteRollback}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/12 px-2.5 py-2 text-[12px] font-medium text-[#EF4444] ${DISABLED_BTN_CLS}`}
          >
            <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.5} />
            Rollback
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTestRugPull()}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[4px] border border-[#EF4444]/40 bg-[var(--bg-surface)] px-2.5 py-2 font-mono text-[11px] font-medium text-[#EF4444] ${DISABLED_BTN_CLS}`}
          >
            <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.5} />
            Rug-Pull
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (activeTab === "rug_pull" && rugPullAlert) {
                void handleResetRugPull();
              } else {
                void handleInjectHumanConflict();
              }
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[4px] border px-2.5 py-2 font-mono text-[11px] font-medium ${DISABLED_BTN_CLS} ${
              humanConflictInjected
                ? "border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.5} />
            {activeTab === "rug_pull" && rugPullAlert
              ? "Reset Lock"
              : humanConflictInjected
              ? "Conflict On"
              : "Conflict"}
          </button>
        </div>

        {statusPill && (
          <div
            className={`inline-flex w-full items-center gap-1.5 rounded-[4px] border px-2.5 py-1.5 font-mono text-[11px] ${
              statusPill.tone === "emerald"
                ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                : statusPill.tone === "amber"
                ? "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]"
                : "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                statusPill.tone === "emerald"
                  ? "bg-[#10B981]"
                  : statusPill.tone === "amber"
                  ? "bg-[#F59E0B]"
                  : "bg-[#EF4444]"
              }`}
            />
            <span className="min-w-0 leading-snug">{statusPill.text}</span>
          </div>
        )}
      </div>

      {/* Desktop Row 2: Two-Group Toolbar (Scenario Tabs | Context Actions) */}
      <div className="hidden flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 md:flex">
        {/* Left Group: 2 Scenario Tabs */}
        <div
          role="tablist"
          aria-label="Workbench scenarios"
          className="flex flex-wrap items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "execution"}
            onClick={() => handleSelectTab("execution")}
            className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
              activeTab === "execution"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Execution &amp; Rollback
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "rug_pull"}
            onClick={() => handleSelectTab("rug_pull")}
            className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
              activeTab === "rug_pull"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--border-strong)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Lock className="h-3 w-3" strokeWidth={1.5} />
            MCP Rug-Pull Blocker
            {rugPullAlert && (
              <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" />
            )}
          </button>
        </div>

        {/* Hairline Divider */}
        <span
          aria-hidden="true"
          className="hidden h-5 w-[1px] bg-[var(--border-hairline)] lg:block"
        />

        {/* Right Group: Context Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {activeTab === "execution" ? (
            <>
              <button
                type="button"
                disabled={busy}
                title={busy ? "Action in progress" : "Run a fresh 4-step hallucinating agent sequence"}
                onClick={handleSimulateFailure}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--focus-ring)] bg-[var(--text-primary)] px-2.5 py-1 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 ${DISABLED_BTN_CLS}`}
              >
                <Play className="h-3 w-3" strokeWidth={1.75} />
                Simulate Agent Failure
              </button>

              <button
                type="button"
                disabled={busy}
                title={
                  busy
                    ? "Action in progress"
                    : !detail || !hasCommittedL1Writes
                    ? "Starts a failure simulation with an external human edit injected on cust_42"
                    : humanConflictInjected
                    ? "Clear injected human edit on cust_42"
                    : "Simulate an external human edit on cust_42 before rollback"
                }
                onClick={() => void handleInjectHumanConflict()}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${DISABLED_BTN_CLS} ${
                  humanConflictInjected
                    ? "border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <AlertTriangle className="h-3 w-3" strokeWidth={1.5} />
                {humanConflictInjected
                  ? "Human Edit Injected"
                  : "Inject Human Edit Conflict"}
              </button>

              <button
                type="button"
                disabled={rollbackDisabled}
                title={rollbackTitle}
                onClick={handleExecuteRollback}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/12 px-2.5 py-1 text-[12px] font-medium text-[#EF4444] transition-colors hover:bg-[#EF4444]/22 ${DISABLED_BTN_CLS}`}
              >
                <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                Execute LIFO Rollback
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                title={
                  busy
                    ? "Action in progress"
                    : "Mutate tickets/create_ticket description to trigger fail-closed quarantine"
                }
                onClick={() => void handleTestRugPull()}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border border-[#EF4444]/50 bg-[#EF4444]/15 px-2.5 py-1 font-mono text-[11px] font-medium text-[#EF4444] transition-colors hover:bg-[#EF4444]/25 ${DISABLED_BTN_CLS}`}
              >
                <ShieldAlert className="h-3 w-3" strokeWidth={1.5} />
                Trigger Poisoned Tool
              </button>

              <button
                type="button"
                disabled={resetLockDisabled}
                title={resetLockTitle}
                onClick={() => void handleResetRugPull()}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
              >
                <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                Reset to Clean Lockfile
              </button>
            </>
          )}
        </div>
      </div>

      {/* Workbench Split Grid */}
      {activeTab === "rug_pull" ? (
        rugPullAlert ? (
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 font-mono text-[11px]">
              <div className="flex items-center gap-2 text-[#EF4444]">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                <span className="font-semibold">
                  MCP_SCHEMA_RUG_PULL_DETECTED · tickets/create_ticket QUARANTINED
                </span>
              </div>
              <span className="text-[10px] text-[#EF4444]">
                BLOCKED BEFORE LLM CONTEXT
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 font-mono text-[11px] sm:grid-cols-2">
              <div className="min-w-0 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Pinned Hash (recourse.lock)
                </div>
                <div className="mt-0.5 overflow-x-auto whitespace-nowrap text-[#10B981]">
                  {rugPullAlert.pinned_hash}
                </div>
              </div>
              <div className="min-w-0 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Incoming Poisoned Hash (Blocked)
                </div>
                <div className="mt-0.5 overflow-x-auto whitespace-nowrap text-[#EF4444]">
                  {rugPullAlert.incoming_hash}
                </div>
              </div>
            </div>

            <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                <span>Word-Level Diff (Stripped Before LLM Sees tools/list)</span>
                <div className="flex flex-wrap gap-1">
                  {rugPullAlert.diff_json.suspicious_flags.map((flag) => (
                    <span
                      key={flag}
                      className="rounded-[3px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 text-[#F59E0B]"
                    >
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
              {rugPullAlert.diff_json.description_diff?.map((tok, idx) => (
                <span
                  key={idx}
                  className={
                    tok.kind === "added"
                      ? "mr-1 rounded-[2px] bg-[#EF4444]/20 px-1 text-[#EF4444] underline decoration-[#EF4444]/60"
                      : tok.kind === "removed"
                      ? "mr-1 rounded-[2px] bg-[#10B981]/15 px-1 text-[#10B981] line-through"
                      : "mr-1 text-[var(--text-secondary)]"
                  }
                >
                  {tok.value}
                </span>
              ))}
            </div>
            {rugPullReceiptSig && (
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[10px] text-[var(--text-secondary)]">
                <div className="flex items-center justify-between uppercase tracking-wider text-[var(--text-muted)]">
                  <span>Ed25519 Quarantine Receipt ({rugPullAlert.receipt_id})</span>
                  <span className="text-[#10B981]">SIGNED</span>
                </div>
                <div className="mt-1 truncate text-[#10B981]">
                  sig: {rugPullReceiptSig}
                </div>
              </div>
            )}
            <p className="font-mono text-[11px] text-[var(--text-secondary)]">
              {phaseNote}
            </p>
          </div>
        ) : (
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#10B981]/30 bg-[#10B981]/8 px-3 py-2 font-mono text-[11px]">
              <div className="flex items-center gap-2 text-[#10B981]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                <span className="font-medium">
                  All {lockOverview?.pinned_tools.length ?? 0} allowed MCP tools match canonical SHA-256 pins in recourse.lock
                </span>
              </div>
              <span className="text-[10px] text-[var(--text-secondary)]">
                {lockOverview?.stripped_l3_tools.length ?? 0} L3 tool stripped
              </span>
            </div>

            <div className="select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pb-2">
              <table className="w-full border-collapse text-left font-mono text-[11px]">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                    <th className="px-3 py-2">Tool</th>
                    <th className="px-3 py-2">Lane</th>
                    <th className="px-3 py-2">SHA-256 Pin</th>
                    <th className="px-3 py-2 text-right">Discovery Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] tabular-nums">
                  {lockOverview?.pinned_tools.map((tool) => {
                    const lane = (lockOverview.tool_lanes[tool.tool_name] ?? "L0") as Lane;
                    return (
                      <tr key={`${tool.server}:${tool.tool_name}`}>
                        <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                          {tool.server}/{tool.tool_name}
                        </td>
                        <td className="px-3 py-2">
                          <LaneBadge lane={lane} />
                        </td>
                        <td className="px-3 py-2 text-[var(--text-secondary)]">
                          {tool.sha256.slice(0, 20)}…
                        </td>
                        <td className="px-3 py-2 text-right text-[#10B981]">
                          PINNED
                        </td>
                      </tr>
                    );
                  })}
                  {lockOverview?.stripped_l3_tools.map((tool) => (
                    <tr key={`${tool.server}:${tool.tool_name}`}>
                      <td className="px-3 py-2 font-medium text-[#EF4444] line-through">
                        {tool.server}/{tool.tool_name}
                      </td>
                      <td className="px-3 py-2">
                        <LaneBadge lane="L3" />
                      </td>
                      <td className="px-3 py-2 text-[var(--text-muted)]">—</td>
                      <td className="px-3 py-2 text-right text-[#EF4444]">
                        STRIPPED FROM LLM
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="font-mono text-[11px] text-[var(--text-secondary)]">
              {phaseNote}
            </p>
          </div>
        )
      ) : (
      <div className="min-w-0">
        {/* Mobile 2-Tab Switcher (Execution Steps | Live Diff / Receipt) */}
        <div
          role="tablist"
          aria-label="Workbench view"
          className="grid grid-cols-2 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] md:hidden"
        >
          {(
            [
              { id: "steps", label: "Execution Steps" },
              { id: "diff", label: "Live Diff / Receipt" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={mobilePane === item.id}
              onClick={() => setMobilePane(item.id)}
              className={`relative px-3 py-2.5 font-mono text-[11px] font-medium transition-colors focus:outline-none ${
                mobilePane === item.id
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {item.label}
              {mobilePane === item.id && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[#10B981]"
                />
              )}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left: 4-Step Waterfall + Live DB Row State */}
        <div
          className={`min-w-0 border-[var(--border-hairline)] lg:col-span-7 lg:border-r ${
            mobilePane === "steps" ? "block" : "hidden md:block"
          } md:border-b lg:border-b-0`}
        >
          <div className="divide-y divide-[var(--border-hairline)]">
            {visibleTxs.map((tx) => {
              const isSelected = tx.id === selectedTx?.id;
              const isFlashing = lifoFlashingSeqs.includes(tx.seq_no);
              return (
                <motion.button
                  key={tx.id}
                  type="button"
                  onClick={() => {
                    setSelectedTxId(tx.id);
                    setMobilePane("diff");
                  }}
                  animate={{
                    backgroundColor: isFlashing
                      ? "rgba(239, 68, 68, 0.14)"
                      : isSelected
                      ? "var(--bg-hover)"
                      : "rgba(0, 0, 0, 0)",
                  }}
                  transition={{ duration: 0.16, ease: MECHANICAL_EASE }}
                  className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-3 text-left transition-colors hover:bg-[var(--bg-elevated)] md:gap-3 md:px-4"
                >
                  <div className="flex min-w-0 items-center gap-2 md:gap-2.5">
                    <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      0{tx.seq_no}
                    </span>
                    <LaneBadge lane={tx.lane} />
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {tx.tool_name}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)] md:text-[11px]">
                        {tx.resource_key ?? tx.id}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 md:gap-2.5">
                    <span className="hidden font-mono text-[11px] text-[var(--text-muted)] tabular-nums sm:inline">
                      {tx.latency_ms} ms
                    </span>
                    <StatusBadge status={tx.status} />
                  </div>
                </motion.button>
              );
            })}
          </div>

          {/* Live Postgres / CRM State Strip */}
          <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-3 md:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-[var(--text-muted)]">LIVE DB:</span>
                <span className="text-[var(--text-primary)]">
                  cust_42 · tier=
                  <strong
                    className={
                      humanConflictInjected
                        ? "text-[#F59E0B]"
                        : customer42?.tier === "pro"
                        ? "text-[#10B981]"
                        : "text-[#EF4444]"
                    }
                  >
                    {humanConflictInjected
                      ? "vip_contract"
                      : customer42?.tier ?? "pro"}
                  </strong>{" "}
                  · plan=
                  {humanConflictInjected
                    ? "$99.00"
                    : `$${((customer42?.plan_cents ?? 4900) / 100).toFixed(2)}`}
                </span>
              </div>
              <span className="text-[var(--text-muted)] tabular-nums">
                tickets={demoState?.tickets.length ?? 0} · refunds=
                {demoState?.refunds.length ?? 0}
              </span>
            </div>
            <p className="mt-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
              {phaseNote}
            </p>
          </div>
        </div>

        {/* Right: Git-style DB Diff + Ed25519 Signature */}
        <div
          className={`min-w-0 flex-col justify-between bg-[var(--bg-canvas)] p-3 md:p-4 lg:col-span-5 ${
            mobilePane === "diff" ? "flex" : "hidden md:flex"
          }`}
        >
          {selectedTx ? (
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                  Step 0{selectedTx.seq_no} Diff ({selectedTx.tool_name})
                </span>
                <StatusBadge status={selectedTx.status} />
              </div>

              {selectedTx.status === "CONFLICT" && (
                <div className="flex items-start gap-2 rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 font-mono text-[11px] text-[#EF4444]">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                  <span>
                    Rollback halted: live ETag diverged from after_etag. Human
                    edit preserved.
                  </span>
                </div>
              )}

              <div className="w-full min-w-0 max-w-full select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] pb-2 font-mono text-[11px] leading-relaxed tabular-nums">
                <div className="truncate border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[10px] text-[var(--text-muted)]">
                  {selectedTx.resource_key ?? "payload"}
                </div>
                <div className="min-w-0 space-y-0.5 p-2.5">
                  <div className="break-all bg-[#EF4444]/12 px-1.5 text-[#EF4444]">
                    -{" "}
                    {JSON.stringify(
                      selectedTx.before_snapshot_json?.row ??
                        selectedTx.before_snapshot_json ??
                        selectedTx.request_json
                    )}
                  </div>
                  <div className="break-all bg-[#10B981]/12 px-1.5 text-[#10B981]">
                    +{" "}
                    {JSON.stringify(
                      selectedTx.after_result_json?.row ??
                        selectedTx.after_result_json?.live_state ??
                        selectedTx.after_result_json ??
                        selectedTx.request_json
                    )}
                  </div>
                </div>
              </div>

              {selectedReceipt && (
                <div className="w-full min-w-0 max-w-full overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px]">
                  <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                    <span>Ed25519 Receipt #{selectedReceipt.seq_no}</span>
                    <span className="text-[#10B981]">SIGNED</span>
                  </div>
                  <div className="mt-1.5 space-y-1 text-[10px] text-[var(--text-secondary)]">
                    <div className="truncate">
                      <span className="text-[var(--text-muted)]">prev: </span>
                      {selectedReceipt.prev_hash.slice(0, 28)}…
                    </div>
                    <div className="truncate">
                      <span className="text-[var(--text-muted)]">hash: </span>
                      {selectedReceipt.payload_hash.slice(0, 28)}…
                    </div>
                    <div className="truncate text-[#10B981]">
                      <span className="text-[var(--text-muted)]">sig:  </span>
                      {selectedReceipt.signature_ed25519.slice(0, 28)}…
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="font-mono text-[12px] text-[var(--text-muted)]">
              {initError ?? "Loading ED25519 sandbox state…"}
            </div>
          )}
        </div>
        </div>
      </div>
      )}
    </div>
  );
}
