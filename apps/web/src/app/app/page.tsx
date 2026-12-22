"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  GitFork,
  Layers,
  ListChecks,
  Lock,
  Moon,
  Play,
  Plug,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Terminal,
  XCircle,
} from "lucide-react";
import {
  approveSchemaAlertOnProxy,
  approveStagedOnProxy,
  checkProxyHealth,
  fetchLockfile,
  fetchPolicy,
  fetchRunDetail,
  fetchRuns,
  fetchStagingQueue,
  rejectStagedOnProxy,
  resetDemoOnProxy,
  resetLockfileOnProxy,
  rollbackRunOnProxy,
  subscribeProxyEvents,
  triggerDemoOnProxy,
  verifyLockfileOnProxy,
  verifyRunOnProxy,
} from "@/lib/api";
import {
  ClientSandboxEngine,
  DEFAULT_POLICY_SUMMARY,
  DEFAULT_RECOURSE_TOML,
} from "@/lib/sandbox-engine";
import type {
  DemoScenario,
  LockfileOverview,
  PolicySummary,
  RunDetail,
  RunRecord,
  TransactionRecord,
} from "@/lib/types";
import { CodeBlock } from "@/components/CodeBlock";
import { CommandPalette, type NavSection } from "@/components/CommandPalette";
import { ConnectAgentModal } from "@/components/ConnectAgentModal";
import { ExecutionDag } from "@/components/ExecutionDag";
import { ForensicInspector } from "@/components/ForensicInspector";
import { RecourseLogo } from "@/components/RecourseLogo";
import { RollbackModal } from "@/components/RollbackModal";
import { SchemaLockView } from "@/components/SchemaLockView";
import { LaneBadge, StatusBadge, statusDotColor } from "@/components/StatusPill";

const MECHANICAL_EASE: [number, number, number, number] = [0.2, 0, 0, 1];

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function summarizeDiffDelta(tx: TransactionRecord): string {
  if (tx.status === "CONFLICT") return "ETag conflict";
  if (tx.status === "ROLLED_BACK") return "Unwound (LIFO)";
  if (tx.status === "BLOCKED") return "Rejected (L3)";
  if (tx.status === "STAGED") {
    const cents = Number(tx.request_json.amount_cents ?? 0);
    return cents > 0 ? `${formatCents(cents)} staged` : "Awaiting sign-off";
  }
  if (tx.lane === "L0") return "ETag captured";
  if (tx.tool_name === "update_row") {
    const beforeTier = (tx.before_snapshot_json?.row as Record<string, unknown> | undefined)
      ?.tier;
    const afterTier = (tx.after_result_json?.row as Record<string, unknown> | undefined)
      ?.tier;
    if (beforeTier && afterTier) return `${String(beforeTier)} -> ${String(afterTier)}`;
  }
  if (tx.tool_name === "create_ticket") {
    const tid = tx.after_result_json?.ticket_id;
    if (tid) return `+${String(tid)}`;
  }
  return tx.status;
}

export default function ControlPlanePage() {
  const sandboxRef = useRef<ClientSandboxEngine | null>(null);
  if (!sandboxRef.current) {
    sandboxRef.current = new ClientSandboxEngine();
  }

  const [mode, setMode] = useState<"live" | "sandbox">("sandbox");
  const [latencyMs, setLatencyMs] = useState<number>(1.2);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [section, setSection] = useState<NavSection>("runs");
  const [canvasView, setCanvasView] = useState<"waterfall" | "dag">("waterfall");

  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [stagedQueue, setStagedQueue] = useState<TransactionRecord[]>([]);
  const [policy, setPolicy] = useState<PolicySummary>(DEFAULT_POLICY_SUMMARY);
  const [lockOverview, setLockOverview] = useState<LockfileOverview | null>(null);

  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [lifoHighlightSeqs, setLifoHighlightSeqs] = useState<number[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.add("light");
    } else {
      root.classList.remove("light");
    }
  }, [theme]);

  const loadFromSandbox = useCallback(async (preferRunId?: string | null) => {
    const sb = sandboxRef.current!;
    await sb.ensureSeeded();
    const list = sb.listRuns();
    setRuns(list);
    setStagedQueue(sb.listStaged());
    setLockOverview(await sb.getLockfileOverview());
    const targetId =
      preferRunId && list.some((r) => r.id === preferRunId)
        ? preferRunId
        : list[0]?.id ?? null;
    setActiveRunId(targetId);
    if (targetId) {
      const detail = sb.getRunDetail(targetId);
      setRunDetail(detail);
      if (detail && detail.transactions.length > 0) {
        setSelectedTxId((prev) =>
          prev && detail.transactions.some((t) => t.id === prev)
            ? prev
            : detail.transactions[0].id
        );
      }
    }
  }, []);

  const loadFromProxy = useCallback(async (preferRunId?: string | null) => {
    const [runsRes, stagingRes, policyRes, lockRes] = await Promise.all([
      fetchRuns(),
      fetchStagingQueue(),
      fetchPolicy(),
      fetchLockfile(),
    ]);
    setLatencyMs(runsRes.latencyMs);
    setRuns(runsRes.data.runs);
    setStagedQueue(stagingRes.data.staged);
    setPolicy(policyRes.data);
    setLockOverview(lockRes.data);

    const targetId =
      preferRunId && runsRes.data.runs.some((r) => r.id === preferRunId)
        ? preferRunId
        : runsRes.data.runs[0]?.id ?? null;
    setActiveRunId(targetId);
    if (targetId) {
      const detailRes = await fetchRunDetail(targetId);
      setRunDetail(detailRes.data);
      setLatencyMs(detailRes.latencyMs);
      if (detailRes.data.transactions.length > 0) {
        setSelectedTxId((prev) =>
          prev && detailRes.data.transactions.some((t) => t.id === prev)
            ? prev
            : detailRes.data.transactions[0].id
        );
      }
    } else {
      setRunDetail(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    async function init() {
      try {
        const health = await checkProxyHealth();
        if (!active) return;
        setMode("live");
        setLatencyMs(health.latencyMs);
        await loadFromProxy(null);
        unsubscribe = subscribeProxyEvents(() => {
          setActiveRunId((curr) => {
            void loadFromProxy(curr);
            return curr;
          });
        });
      } catch {
        if (!active) return;
        setMode("sandbox");
        await loadFromSandbox(null);
      }
    }
    void init();

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [loadFromProxy, loadFromSandbox]);

  const selectRun = async (runId: string) => {
    setActiveRunId(runId);
    setBannerError(null);
    setInspectorDrawerOpen(false);
    if (mode === "live") {
      try {
        const res = await fetchRunDetail(runId);
        setRunDetail(res.data);
        setLatencyMs(res.latencyMs);
        setSelectedTxId(res.data.transactions[0]?.id ?? null);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : "Failed to load run");
      }
    } else {
      const detail = sandboxRef.current!.getRunDetail(runId);
      setRunDetail(detail);
      setSelectedTxId(detail?.transactions[0]?.id ?? null);
    }
  };

  const handleTriggerScenario = async (scenario: DemoScenario) => {
    setSimMenuOpen(false);
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        const res = await triggerDemoOnProxy(scenario);
        setLatencyMs(res.latencyMs);
        await loadFromProxy(res.data.run_id);
      } else {
        const res = await sandboxRef.current!.triggerScenario(scenario);
        await loadFromSandbox(res.run_id);
      }
      setSection(scenario === "rug_pull" ? "lock" : "runs");
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Simulation failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleVerifyLockfile = async () => {
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        await verifyLockfileOnProxy();
        await loadFromProxy(activeRunId);
      } else {
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Lockfile verify failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleApproveSchemaAlert = async (alertId: string) => {
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        await approveSchemaAlertOnProxy(alertId);
        await loadFromProxy(activeRunId);
      } else {
        await sandboxRef.current!.approveSchemaAlert(alertId);
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Re-pin approval failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleResetDemoState = async () => {
    setSimMenuOpen(false);
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        await resetDemoOnProxy(true);
        await loadFromProxy(null);
      } else {
        await sandboxRef.current!.resetAllDemoData();
        await loadFromSandbox(null);
      }
      setSection("runs");
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleResetLockfile = async () => {
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        await resetLockfileOnProxy();
        await loadFromProxy(activeRunId);
      } else {
        sandboxRef.current!.resetLockfile();
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Lockfile reset failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleVerifyChain = async () => {
    if (!activeRunId) return;
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        const res = await verifyRunOnProxy(activeRunId);
        setLatencyMs(res.latencyMs);
        await loadFromProxy(activeRunId);
      } else {
        await sandboxRef.current!.verifyRun(activeRunId);
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setBusyAction(false);
    }
  };

  const animateLifoUnwind = async (seqsDesc: number[]) => {
    for (const s of seqsDesc) {
      setLifoHighlightSeqs((prev) => [...prev, s]);
      await new Promise((r) => setTimeout(r, 140));
    }
    setTimeout(() => setLifoHighlightSeqs([]), 900);
  };

  const handleConfirmRollback = async (force: boolean) => {
    if (!activeRunId) return;
    setBusyAction(true);
    setBannerError(null);
    const reversibleSeqs = (runDetail?.transactions ?? [])
      .filter((t) => t.lane === "L1" && t.status === "COMMITTED")
      .sort((a, b) => b.seq_no - a.seq_no)
      .map((t) => t.seq_no);

    try {
      await animateLifoUnwind(reversibleSeqs);
      if (mode === "live") {
        const res = await rollbackRunOnProxy(activeRunId, force);
        setLatencyMs(res.latencyMs);
        await loadFromProxy(activeRunId);
      } else {
        await sandboxRef.current!.rollbackRun(activeRunId, force);
        await loadFromSandbox(activeRunId);
      }
      setRollbackOpen(false);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Rollback failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleApproveStaged = async (txId: string) => {
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        const res = await approveStagedOnProxy(txId);
        setLatencyMs(res.latencyMs);
        await loadFromProxy(activeRunId);
      } else {
        await sandboxRef.current!.approveStaged(txId);
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Approval failed");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRejectStaged = async (txId: string) => {
    setBusyAction(true);
    setBannerError(null);
    try {
      if (mode === "live") {
        const res = await rejectStagedOnProxy(txId);
        setLatencyMs(res.latencyMs);
        await loadFromProxy(activeRunId);
      } else {
        await sandboxRef.current!.rejectStaged(txId);
        await loadFromSandbox(activeRunId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Rejection failed");
    } finally {
      setBusyAction(false);
    }
  };

  const selectedTx = useMemo(
    () => runDetail?.transactions.find((t) => t.id === selectedTxId) ?? null,
    [runDetail, selectedTxId]
  );

  const selectedReceipt = useMemo(() => {
    if (!runDetail || !selectedTx) return null;
    const matching = runDetail.receipts.filter((r) => r.tx_id === selectedTx.id);
    return matching[matching.length - 1] ?? null;
  }, [runDetail, selectedTx]);

  const reversibleL1Lifo = useMemo(
    () =>
      (runDetail?.transactions ?? [])
        .filter((t) => t.lane === "L1" && t.status === "COMMITTED")
        .sort((a, b) => b.seq_no - a.seq_no),
    [runDetail]
  );

  const stagedInRun = useMemo(
    () => (runDetail?.transactions ?? []).filter((t) => t.status === "STAGED"),
    [runDetail]
  );

  const activeAlertCount = useMemo(
    () =>
      (lockOverview?.alerts ?? []).filter((a) => a.status === "BLOCKED").length,
    [lockOverview]
  );

  // Filter internal `recourse-schema-lock` runs out of Recent Runs so schema alerts live in Schema Lock
  const visibleRuns = useMemo(
    () =>
      runs.filter(
        (r) => r.agent_id !== "recourse-schema-lock" && r.id !== "run_schema_lock"
      ),
    [runs]
  );

  // Accurate p50 proxy overhead from recorded transaction latencies (excluding browser/demo waits)
  const proxyP50Ms = useMemo(() => {
    const txs = runDetail?.transactions ?? [];
    if (txs.length === 0) return latencyMs;
    const sorted = txs.map((t) => Math.max(0, t.latency_ms)).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid];
    return Math.max(0.1, median);
  }, [runDetail, latencyMs]);

  const runStatusBanner = useMemo(() => {
    if (!runDetail) return null;
    const status = runDetail.run.status;
    if (status === "CONFLICT") {
      const conflictTx = runDetail.transactions.find(
        (t) => t.status === "CONFLICT"
      );
      if (conflictTx) {
        return {
          tone: "crimson" as const,
          text: `Step #${conflictTx.seq_no} halted rollback because ${
            conflictTx.resource_key ?? conflictTx.tool_name
          } was modified externally after the agent write. Human edits were preserved.`,
        };
      }
      return {
        tone: "crimson" as const,
        text: "Conflict detected: live state diverged from the recorded ETag. External edits were preserved.",
      };
    }
    if (status === "STAGED") {
      return {
        tone: "amber" as const,
        text: "Execution paused at an irreversible L2 action. Review the staging bar below to Approve & Commit or Reject & Abort.",
      };
    }
    if (status === "ROLLED_BACK") {
      return {
        tone: "neutral" as const,
        text: "Run rolled back in reverse LIFO order. Select any L1 row to inspect its preserved Before/After diff and restoration payload.",
      };
    }
    return null;
  }, [runDetail]);

  const renderSimMenu = (align: "left" | "right") =>
    simMenuOpen ? (
      <div
        className={`absolute z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1 shadow-xl ${
          align === "right" ? "right-0" : "left-0 sm:left-auto sm:right-0"
        }`}
      >
        <button
          type="button"
          onClick={() => handleTriggerScenario("standard")}
          className="flex w-full flex-col items-start rounded-[4px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="text-[12px] font-medium text-[var(--text-primary)]">
            1. Hallucinating Agent
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            L0 read → L1 DB + ticket → L2 refund → L3 drop
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleTriggerScenario("human_conflict")}
          className="flex w-full flex-col items-start rounded-[4px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="text-[12px] font-medium text-[var(--text-primary)]">
            2. Human-Edit Conflict
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            External DB edit halts LIFO rollback cleanly
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleTriggerScenario("race_condition")}
          className="flex w-full flex-col items-start rounded-[4px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="text-[12px] font-medium text-[var(--text-primary)]">
            3. Multi-Agent Race Condition
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            Stale ETag read snapshot blocks concurrent write
          </span>
        </button>
        <button
          type="button"
          onClick={() => handleTriggerScenario("rug_pull")}
          className="flex w-full flex-col items-start rounded-[4px] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="text-[12px] font-medium text-[#EF4444]">
            4. Upstream MCP Rug Pull
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            Poisons tool schema; quarantines before LLM sees it
          </span>
        </button>
        <div className="my-1 border-t border-[var(--border-hairline)]" />
        <button
          type="button"
          onClick={() => void handleResetDemoState()}
          className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-left text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
          Reset Demo State
        </button>
      </div>
    ) : null;

  const navItems = [
    {
      id: "runs" as const,
      label: "Runs",
      shortLabel: "Runs",
      icon: ListChecks,
      badge: visibleRuns.length,
    },
    {
      id: "staging" as const,
      label: "Staging Queue",
      shortLabel: "Staging",
      icon: AlertTriangle,
      badge: stagedQueue.length,
    },
    {
      id: "lock" as const,
      label: "Schema Lock",
      shortLabel: "Lock",
      icon: Lock,
      badge: activeAlertCount,
    },
    {
      id: "policy" as const,
      label: "Policy (recourse.toml)",
      shortLabel: "Policy",
      icon: FileCode2,
    },
    {
      id: "ledger" as const,
      label: "Receipt Ledger",
      shortLabel: "Receipts",
      icon: ShieldCheck,
    },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Utility Bar (44px) */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2 text-[var(--text-primary)] hover:opacity-80"
          >
            <RecourseLogo className="h-4 w-4" />
            <span className="text-[13px] font-semibold tracking-tight">
              RECOURSE
            </span>
          </Link>
          <span className="h-3.5 w-[1px] shrink-0 bg-[var(--border-hairline)]" />
          <div
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wider sm:px-2 ${
              mode === "live"
                ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                : "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                mode === "live" ? "bg-[#10B981]" : "bg-[#F59E0B]"
              }`}
            />
            <span className="sm:hidden">
              {mode === "live" ? "LIVE" : "SANDBOX"}
            </span>
            <span className="hidden sm:inline">
              {mode === "live" ? "LIVE PROXY" : "SANDBOX MODE"}
            </span>
          </div>
          <span className="hidden rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums sm:inline-block">
            p50 {proxyP50Ms.toFixed(1)} ms
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setConnectOpen(true)}
            className="hidden items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] md:inline-flex"
          >
            <Plug className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
            Connect Agent
          </button>

          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="hidden items-center gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex"
          >
            <span>Command</span>
            <kbd className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 text-[10px]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title="Toggle Paper Light / Obsidian Dark"
            className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {theme === "dark" ? (
              <Sun className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <Moon className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
          </button>

          <div className="relative hidden lg:block">
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setSimMenuOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              <Play className="h-3 w-3 text-[#10B981]" strokeWidth={1.75} />
              <span>Run Chaos Simulation</span>
              <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
            </button>
            {renderSimMenu("right")}
          </div>
        </div>
      </header>

      {/* Mobile & Tablet Horizontal Scrollable Tab Bar (<lg) */}
      <nav
        aria-label="Control plane sections"
        className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 lg:hidden"
      >
        {navItems.map((nav) => {
          const active = section === nav.id;
          return (
            <button
              key={nav.id}
              type="button"
              onClick={() => {
                setSection(nav.id);
                setInspectorDrawerOpen(false);
                setSimMenuOpen(false);
              }}
              className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-[12px] font-medium transition-colors focus:outline-none ${
                active
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{nav.shortLabel}</span>
              {"badge" in nav && typeof nav.badge === "number" && (
                <span
                  className={`rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                    nav.id === "lock" && nav.badge > 0
                      ? "bg-[#EF4444]/15 text-[#EF4444]"
                      : nav.id === "staging" && nav.badge > 0
                      ? "bg-[#F59E0B]/15 text-[#F59E0B]"
                      : "bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                  }`}
                >
                  {nav.badge}
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[#10B981]"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Main 3-Pane Workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Left Rail (hidden on <lg, fixed 224px on lg+) */}
        <aside className="hidden w-56 shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:flex">
          <nav className="space-y-0.5 border-b border-[var(--border-hairline)] p-2">
            {navItems.map((nav) => {
              const Icon = nav.icon;
              const active = section === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => {
                    setSection(nav.id);
                    setInspectorDrawerOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                    active
                      ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                    <span className="truncate">{nav.label}</span>
                  </span>
                  {"badge" in nav && typeof nav.badge === "number" && (
                    <span
                      className={`shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                        nav.id === "lock" && nav.badge > 0
                          ? "bg-[#EF4444]/15 text-[#EF4444]"
                          : nav.id === "staging" && nav.badge > 0
                          ? "bg-[#F59E0B]/15 text-[#F59E0B]"
                          : "bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                      }`}
                    >
                      {nav.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="border-b border-[var(--border-hairline)] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Recent Runs
          </div>

          <div className="min-h-0 flex-1 divide-y divide-[var(--border-hairline)] overflow-y-auto pb-6">
            {visibleRuns.map((run) => {
              const active = run.id === activeRunId && section === "runs";
              return (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => {
                    setSection("runs");
                    void selectRun(run.id);
                  }}
                  className={`flex w-full flex-col gap-1 border-l-2 px-3 py-2.5 text-left transition-colors ${
                    active
                      ? "border-l-[var(--focus-ring)] bg-[var(--bg-hover)]"
                      : "border-l-transparent hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--text-primary)]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${statusDotColor(
                          run.status
                        )}`}
                      />
                      {run.id}
                      {run.tainted && (
                        <span
                          title="Run ingested untrusted external data — subsequent L1 writes automatically escalate to L2 approval."
                          className="rounded-[3px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1 py-0 font-mono text-[9px] font-semibold tracking-wider text-[#F59E0B]"
                        >
                          TAINTED
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                      {run.blast_writes_count}{" "}
                      {run.blast_writes_count === 1 ? "write" : "writes"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                    <span className="truncate">{run.agent_id}</span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {run.status}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Workspace: Main Canvas + optional Forensic Inspector */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto xl:flex-row xl:overflow-hidden">
          {/* Center Canvas */}
          <main className="flex w-full min-w-0 shrink-0 flex-col overflow-x-hidden bg-[var(--bg-canvas)] xl:min-h-0 xl:min-w-[360px] xl:flex-1 xl:shrink xl:overflow-y-auto">
            {bannerError && (
              <div className="flex items-center justify-between border-b border-[#EF4444]/35 bg-[#EF4444]/10 px-4 py-2 font-mono text-[12px] text-[#EF4444]">
                <span>{bannerError}</span>
                <button
                  type="button"
                  onClick={() => setBannerError(null)}
                  className="underline"
                >
                  dismiss
                </button>
              </div>
            )}

            {section === "runs" && runDetail && (
              <div className="flex min-w-0 flex-col xl:flex-1">
                {/* Run Header */}
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="font-mono text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                        {runDetail.run.id}
                      </h1>
                      <StatusBadge status={runDetail.run.status} />
                      {runDetail.run.tainted && (
                        <span
                          title="This run invoked an untrusted_source tool. Subsequent L1 writes are automatically escalated to L2 human approval."
                          className="inline-flex items-center gap-1 rounded-[4px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F59E0B]"
                        >
                          <AlertTriangle className="h-3 w-3" strokeWidth={1.5} />
                          TAINTED
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          runDetail.verification.valid
                            ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                            : "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
                        }`}
                      >
                        {runDetail.verification.valid ? (
                          <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
                        ) : (
                          <ShieldAlert className="h-3 w-3" strokeWidth={1.5} />
                        )}
                        {runDetail.verification.valid
                          ? "ED25519 VERIFIED"
                          : "HASH CHAIN BROKEN"}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                      <span>agent: {runDetail.run.agent_id}</span>
                      <span>delegator: {runDetail.run.delegator_id}</span>
                      <span>
                        writes: {runDetail.run.blast_writes_count}/
                        {policy.blast_radius.max_writes_per_run}
                      </span>
                      <span>
                        spend: {formatCents(runDetail.run.blast_spend_cents)}/
                        {formatCents(policy.blast_radius.max_spend_cents_per_run)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                  <div className="relative lg:hidden">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => setSimMenuOpen((o) => !o)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <Play className="h-3 w-3 text-[#10B981]" strokeWidth={1.75} />
                      <span>Run Chaos Simulation</span>
                      <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
                    </button>
                    {renderSimMenu("left")}
                  </div>

                  <div className="inline-flex rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setCanvasView("waterfall")}
                      className={`inline-flex items-center gap-1 rounded-[3px] px-2 py-1 text-[11px] font-medium ${
                        canvasView === "waterfall"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <Layers className="h-3 w-3" strokeWidth={1.5} />
                      Waterfall
                    </button>
                    <button
                      type="button"
                      onClick={() => setCanvasView("dag")}
                      className={`inline-flex items-center gap-1 rounded-[3px] px-2 py-1 text-[11px] font-medium ${
                        canvasView === "dag"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <GitFork className="h-3 w-3" strokeWidth={1.5} />
                      DAG
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleVerifyChain}
                    disabled={busyAction}
                    className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                    Verify Chain
                  </button>

                  <button
                    type="button"
                    onClick={() => setRollbackOpen(true)}
                    disabled={busyAction || reversibleL1Lifo.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/10 px-2.5 py-1.5 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/20 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                    Rollback Run
                  </button>
                </div>
              </div>

              {/* Inline L2 Staging Decision Bar */}
              {stagedInRun.map((tx) => {
                const amountCents = Number(tx.request_json.amount_cents ?? 0);
                return (
                  <motion.div
                    key={tx.id}
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.16, ease: MECHANICAL_EASE }}
                    className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F59E0B]/35 bg-[#F59E0B]/10 px-5 py-2.5"
                  >
                    <div className="flex items-center gap-3">
                      <span className="rounded-[4px] border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F59E0B]">
                        L2 INPUT REQUIRED
                      </span>
                      <div className="text-[12px]">
                        <span className="font-mono font-medium text-[var(--text-primary)]">
                          {tx.tool_name}
                        </span>{" "}
                        <span className="text-[var(--text-secondary)]">
                          ({tx.resource_key ?? tx.id})
                        </span>
                        {amountCents > 0 && (
                          <span className="ml-2 font-mono font-semibold text-[#F59E0B] tabular-nums">
                            {formatCents(amountCents)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleRejectStaged(tx.id)}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] border border-[#EF4444]/40 bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/15 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        Reject & Abort
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleApproveStaged(tx.id)}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] border border-[#10B981]/45 bg-[#10B981]/15 px-2.5 py-1 text-[12px] font-medium text-[#10B981] hover:bg-[#10B981]/25 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        Approve & Commit
                      </button>
                    </div>
                  </motion.div>
                );
              })}

              {/* Center Canvas Content */}
              <div className="space-y-3 p-4">
                {runStatusBanner && (
                  <div
                    className={`rounded-[4px] border px-3.5 py-2 text-[12px] leading-snug ${
                      runStatusBanner.tone === "crimson"
                        ? "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
                        : runStatusBanner.tone === "amber"
                        ? "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]"
                        : "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {runStatusBanner.text}
                  </div>
                )}

                {canvasView === "waterfall" ? (
                  <div className="w-full min-w-0 select-text overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] pb-2">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                          <th className="px-2 py-2">Seq</th>
                          <th className="px-2 py-2">Tool</th>
                          <th className="px-2 py-2">Lane</th>
                          <th className="px-2 py-2">Resource</th>
                          <th className="px-2 py-2">Status</th>
                          <th className="px-2 py-2 text-right">Time</th>
                          <th className="hidden px-2 py-2 text-right 2xl:table-cell">Delta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)] text-[12px]">
                        {runDetail.transactions.map((tx) => {
                          const isSelected = tx.id === selectedTxId;
                          const isLifoFlashing = lifoHighlightSeqs.includes(
                            tx.seq_no
                          );
                          return (
                            <motion.tr
                              key={tx.id}
                              layout
                              animate={{
                                backgroundColor: isLifoFlashing
                                  ? "rgba(239, 68, 68, 0.14)"
                                  : isSelected
                                  ? "var(--bg-hover)"
                                  : "rgba(0, 0, 0, 0)",
                              }}
                              transition={{ duration: 0.16, ease: MECHANICAL_EASE }}
                              onClick={() => {
                                setSelectedTxId(tx.id);
                                setInspectorDrawerOpen(true);
                              }}
                                className={`cursor-pointer transition-colors hover:bg-[var(--bg-elevated)] ${
                                  isSelected
                                    ? "shadow-[inset_2px_0_0_0_#10B981]"
                                    : ""
                                }`}
                            >
                              <td className="px-2 py-2.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                                #{tx.seq_no}
                              </td>
                              <td className="px-2 py-2.5 font-mono font-medium text-[var(--text-primary)] whitespace-nowrap">
                                {tx.tool_name}
                              </td>
                              <td className="px-2 py-2.5 whitespace-nowrap">
                                <LaneBadge lane={tx.lane} />
                              </td>
                              <td
                                title={tx.resource_key ?? undefined}
                                className="max-w-[140px] truncate px-2 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]"
                              >
                                {tx.resource_key ?? "—"}
                              </td>
                              <td className="px-2 py-2.5 whitespace-nowrap">
                                <StatusBadge status={tx.status} />
                              </td>
                              <td className="px-2 py-2.5 text-right font-mono text-[11px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                                {tx.latency_ms} ms
                              </td>
                              <td className="hidden px-2 py-2.5 text-right font-mono text-[11px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap 2xl:table-cell">
                                {summarizeDiffDelta(tx)}
                              </td>
                            </motion.tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <ExecutionDag
                    transactions={runDetail.transactions}
                    readSnapshots={runDetail.read_snapshots}
                    selectedTxId={selectedTxId}
                    onSelectTx={(id) => {
                      setSelectedTxId(id);
                      setInspectorDrawerOpen(true);
                    }}
                  />
                )}
              </div>
            </div>
          )}

          {section === "staging" && (
            <div className="min-w-0 space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-[15px] font-semibold tracking-tight">
                    L2 Staging Queue
                  </h1>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Irreversible actions halted via MCP{" "}
                    <code className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                      input_required
                    </code>{" "}
                    pending human authorization.
                  </p>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {stagedQueue.length} pending
                </span>
              </div>

              {stagedQueue.length === 0 ? (
                <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-8 text-center font-mono text-[12px] text-[var(--text-muted)]">
                  Staging queue is clear. Trigger a Chaos Simulation to queue an
                  L2 refund.
                </div>
              ) : (
                <div className="space-y-3">
                  {stagedQueue.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex min-w-0 flex-col gap-3 rounded-[6px] border border-[#F59E0B]/35 bg-[var(--bg-surface)] p-4 md:flex-row md:items-start md:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <LaneBadge lane={tx.lane} />
                          <span className="font-mono text-[13px] font-medium">
                            {tx.tool_name}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {tx.run_id} · seq {tx.seq_no}
                          </span>
                        </div>
                        <div className="max-w-full select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 pb-2">
                          <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            <code>{JSON.stringify(tx.request_json, null, 2)}</code>
                          </pre>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSection("runs");
                            void selectRun(tx.run_id).then(() =>
                              setSelectedTxId(tx.id)
                            );
                          }}
                          className="whitespace-nowrap rounded-[4px] border border-[var(--border-hairline)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          Inspect
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleRejectStaged(tx.id)}
                          className="whitespace-nowrap rounded-[4px] border border-[#EF4444]/40 px-2.5 py-1 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/15"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleApproveStaged(tx.id)}
                          className="whitespace-nowrap rounded-[4px] border border-[#10B981]/45 bg-[#10B981]/15 px-2.5 py-1 text-[12px] font-medium text-[#10B981] hover:bg-[#10B981]/25"
                        >
                          Approve &amp; Commit
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {section === "lock" && lockOverview && (
            <SchemaLockView
              overview={lockOverview}
              busy={busyAction}
              onTriggerRugPull={() => void handleTriggerScenario("rug_pull")}
              onVerifyLockfile={() => void handleVerifyLockfile()}
              onResetUpstream={() => void handleResetLockfile()}
              onApproveAlert={(id) => void handleApproveSchemaAlert(id)}
            />
          )}

          {section === "policy" && (
            <div className="min-w-0 space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-[15px] font-semibold tracking-tight">
                    Active Policy Manifest (recourse.toml)
                  </h1>
                  <p className="break-all font-mono text-[11px] text-[var(--text-muted)]">
                    policy_hash: {policy.policy_hash}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1">
                    max_writes: {policy.blast_radius.max_writes_per_run}
                  </span>
                  <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1">
                    max_spend: {formatCents(policy.blast_radius.max_spend_cents_per_run)}
                  </span>
                  <span className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1">
                    max_identical: {policy.blast_radius.max_identical_calls}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  {
                    label: "Host / Origin CSRF Guard",
                    active: true,
                    detail: "Loopback + strict CORS",
                  },
                  {
                    label: "SSRF & Path Traversal Guard",
                    active:
                      (policy.security?.enable_argument_guards ?? true) &&
                      ((policy.security?.block_ssrf ?? true) ||
                        (policy.security?.block_path_traversal ?? true)),
                    detail: "Fail-closed L3 (-32011)",
                  },
                  {
                    label: "Response Secret Scrubber",
                    active: policy.security?.enable_dlp_redaction ?? true,
                    detail: `Cap ${Math.round(
                      (policy.security?.max_response_bytes ?? 65536) / 1024
                    )} KB`,
                  },
                  {
                    label: "Dynamic Taint Escalation",
                    active: policy.security?.escalate_tainted_writes ?? true,
                    detail: "L1 → L2 on untrusted data",
                  },
                ].map((guard) => (
                  <div
                    key={guard.label}
                    className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                        {guard.label}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {guard.detail}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-[4px] border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${
                        guard.active
                          ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                          : "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-muted)]"
                      }`}
                    >
                      {guard.active ? "ACTIVE" : "OFF"}
                    </span>
                  </div>
                ))}
              </div>

              <div className="min-w-0 overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
                <CodeBlock code={DEFAULT_RECOURSE_TOML} lang="toml" />
              </div>
            </div>
          )}

          {section === "ledger" && runDetail && (
            <div className="min-w-0 space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-[15px] font-semibold tracking-tight">
                    Cryptographic Receipt Ledger ({runDetail.run.id})
                  </h1>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    SHA-256 hash-chained &amp; Ed25519 signed execution log.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleVerifyChain}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                  Verify Chain
                </button>
              </div>

              <div className="select-text overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] pb-2">
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      <th className="px-3 py-2">Seq</th>
                      <th className="px-3 py-2">Tx</th>
                      <th className="px-3 py-2">Prev Hash</th>
                      <th className="px-3 py-2">Payload Hash</th>
                      <th className="px-3 py-2">Ed25519 Signature</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] tabular-nums">
                    {runDetail.receipts.map((r) => (
                      <tr
                        key={r.id}
                        onClick={() => {
                          setSelectedTxId(r.tx_id);
                          setSection("runs");
                        }}
                        className="cursor-pointer hover:bg-[var(--bg-elevated)]"
                      >
                        <td className="px-3 py-2 text-[var(--text-muted)]">
                          #{r.seq_no}
                        </td>
                        <td className="px-3 py-2 text-[var(--text-primary)]">
                          {r.tx_id}
                        </td>
                        <td className="px-3 py-2 text-[var(--text-secondary)]">
                          {r.prev_hash.slice(0, 14)}…
                        </td>
                        <td className="px-3 py-2 text-[var(--text-secondary)]">
                          {r.payload_hash.slice(0, 14)}…
                        </td>
                        <td className="px-3 py-2 text-[#10B981]">
                          {r.signature_ed25519.slice(0, 18)}…
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex min-w-0 items-center gap-2 overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                <Terminal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                <span className="break-all">CLI verification: recourse verify {runDetail.run.id}</span>
              </div>
            </div>
          )}
        </main>

        {/* Mobile Slide-Over Backdrop (<lg) */}
        {section === "runs" && inspectorDrawerOpen && (
          <div
            aria-hidden="true"
            onClick={() => setInspectorDrawerOpen(false)}
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px] lg:hidden"
          />
        )}

        {/* Right Forensic Inspector (slide-over drawer on <lg, stacked on lg, 380px side-by-side on xl+) */}
        {section === "runs" && (
          <ForensicInspector
            tx={selectedTx}
            receipt={selectedReceipt}
            allTransactions={runDetail?.transactions ?? []}
            allReceipts={runDetail?.receipts ?? []}
            mobileOpen={inspectorDrawerOpen}
            onClose={() => setInspectorDrawerOpen(false)}
          />
        )}
        </div>
      </div>

      <RollbackModal
        open={rollbackOpen}
        runId={runDetail?.run.id ?? ""}
        reversibleSteps={reversibleL1Lifo}
        stagedSteps={stagedInRun}
        busy={busyAction}
        onCancel={() => setRollbackOpen(false)}
        onConfirm={handleConfirmRollback}
      />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        runs={visibleRuns}
        activeRunId={activeRunId}
        stagedTransactions={stagedQueue}
        onSelectRun={(id) => void selectRun(id)}
        onChangeSection={setSection}
        onTriggerScenario={(s) => void handleTriggerScenario(s)}
        onRequestRollback={() => setRollbackOpen(true)}
        onVerifyChain={() => void handleVerifyChain()}
        onApproveStaged={(txId) => void handleApproveStaged(txId)}
        onRejectStaged={(txId) => void handleRejectStaged(txId)}
      />

      <ConnectAgentModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
      />
    </div>
  );
}
