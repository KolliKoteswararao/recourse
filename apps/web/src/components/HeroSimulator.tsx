"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  AlertTriangle,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { ClientSandboxEngine } from "@/lib/sandbox-engine";
import type { DemoStateSnapshot, RunDetail, TransactionRecord } from "@/lib/types";
import { LaneBadge, StatusBadge } from "./StatusPill";

const MECHANICAL_EASE: [number, number, number, number] = [0.2, 0, 0, 1];

export function HeroSimulator() {
  const engineRef = useRef<ClientSandboxEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new ClientSandboxEngine();
  }

  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [demoState, setDemoState] = useState<DemoStateSnapshot | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [humanConflictInjected, setHumanConflictInjected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lifoFlashingSeqs, setLifoFlashingSeqs] = useState<number[]>([]);
  const [phaseNote, setPhaseNote] = useState<string>(
    "Ready. Click Simulate Agent Failure to execute a 4-step sequence."
  );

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
      const sb = engineRef.current!;
      await sb.ensureSeeded();
      const runs = sb.listRuns();
      if (active && runs[0]) {
        syncFromEngine(runs[0].id);
        setPhaseNote(
          "Step 4 intercepted at L2 Staging ($250.00 refund held). Inspect diff or unwind."
        );
      }
    }
    void seed();
    return () => {
      active = false;
    };
  }, []);

  const handleSimulateFailure = async () => {
    setBusy(true);
    setHumanConflictInjected(false);
    setLifoFlashingSeqs([]);
    try {
      const sb = engineRef.current!;
      const res = await sb.triggerScenario("standard");
      syncFromEngine(res.run_id);
      setPhaseNote(
        "4-step sequence recorded: L0 read → L1 DB tier mutation → L1 ticket → L2 refund staged (L3 drop_table blocked)."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHumanConflict = () => {
    if (!detail || !demoState) return;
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
    if (!detail) return;
    setBusy(true);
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

  const canRollback =
    humanConflictInjected ||
    visibleTxs.some((t) => t.lane === "L1" && t.status === "COMMITTED");

  const customer42 = demoState?.customers.find((c) => c.id === "cust_42");

  return (
    <div className="overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)]">
      {/* Workbench Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
            LIVE TRANSACTIONAL WORKBENCH
          </span>
          <span className="h-3 w-[1px] bg-[var(--border-hairline)]" />
          {detail && (
            <>
              <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                {detail.run.id}
              </span>
              <StatusBadge status={detail.run.status} />
              <span className="inline-flex items-center gap-1 rounded-[4px] border border-[#10B981]/30 bg-[#10B981]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#10B981]">
                <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
                WEBCRYPTO ED25519
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleToggleHumanConflict}
            className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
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
            disabled={busy}
            onClick={handleSimulateFailure}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <Play className="h-3 w-3 text-[#10B981]" strokeWidth={1.75} />
            Simulate Agent Failure
          </button>

          <button
            type="button"
            disabled={busy || !canRollback}
            onClick={handleExecuteRollback}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/12 px-2.5 py-1 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/22 disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Execute LIFO Rollback
          </button>
        </div>
      </div>

      {/* Workbench Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* Left: 4-Step Waterfall + Live DB Row State */}
        <div className="border-b border-[var(--border-hairline)] lg:col-span-7 lg:border-r lg:border-b-0">
          <div className="divide-y divide-[var(--border-hairline)]">
            {visibleTxs.map((tx) => {
              const isSelected = tx.id === selectedTx?.id;
              const isFlashing = lifoFlashingSeqs.includes(tx.seq_no);
              return (
                <motion.button
                  key={tx.id}
                  type="button"
                  onClick={() => setSelectedTxId(tx.id)}
                  animate={{
                    backgroundColor: isFlashing
                      ? "rgba(239, 68, 68, 0.14)"
                      : isSelected
                      ? "var(--bg-hover)"
                      : "rgba(0, 0, 0, 0)",
                  }}
                  transition={{ duration: 0.16, ease: MECHANICAL_EASE }}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-elevated)]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                      0{tx.seq_no}
                    </span>
                    <LaneBadge lane={tx.lane} />
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {tx.tool_name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                        {tx.resource_key ?? tx.id}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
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
          <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <div className="flex items-center gap-2">
                <span className="text-[var(--text-muted)]">LIVE DB ROW:</span>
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
        <div className="flex flex-col justify-between bg-[var(--bg-canvas)] p-4 lg:col-span-5">
          {selectedTx ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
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

              <div className="overflow-hidden rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] font-mono text-[11px] leading-relaxed tabular-nums">
                <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[10px] text-[var(--text-muted)]">
                  {selectedTx.resource_key ?? "payload"}
                </div>
                <div className="p-2.5 space-y-0.5">
                  <div className="bg-[#EF4444]/12 px-1.5 text-[#EF4444]">
                    -{" "}
                    {JSON.stringify(
                      selectedTx.before_snapshot_json?.row ??
                        selectedTx.before_snapshot_json ??
                        selectedTx.request_json
                    )}
                  </div>
                  <div className="bg-[#10B981]/12 px-1.5 text-[#10B981]">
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
                <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px]">
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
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
              Initializing WebCrypto sandbox…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
