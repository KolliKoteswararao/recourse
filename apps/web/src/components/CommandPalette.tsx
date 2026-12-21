"use client";

import React, { useEffect } from "react";
import { Command } from "cmdk";
import {
  CheckCircle2,
  Copy,
  FileCode2,
  ListChecks,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { DemoScenario, RunRecord, TransactionRecord } from "@/lib/types";

export type NavSection = "runs" | "staging" | "lock" | "policy" | "ledger";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runs: RunRecord[];
  activeRunId: string | null;
  stagedTransactions: TransactionRecord[];
  onSelectRun: (runId: string) => void;
  onChangeSection: (section: NavSection) => void;
  onTriggerScenario: (scenario: DemoScenario) => void;
  onRequestRollback: () => void;
  onVerifyChain: () => void;
  onApproveStaged: (txId: string) => void;
  onRejectStaged: (txId: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  runs,
  activeRunId,
  stagedTransactions,
  onSelectRun,
  onChangeSection,
  onTriggerScenario,
  onRequestRollback,
  onVerifyChain,
  onApproveStaged,
  onRejectStaged,
}: CommandPaletteProps) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [open, onOpenChange]);

  if (!open) return null;

  const copyCli = (cmd: string) => {
    navigator.clipboard.writeText(cmd);
    onOpenChange(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-[14vh] px-4"
      onClick={() => onOpenChange(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        <Command className="w-full">
          <div className="border-b border-[var(--border-hairline)] px-3 py-2.5">
            <Command.Input
              autoFocus
              placeholder="Search runs, approve L2 staging, rollback, or copy CLI..."
              className="w-full bg-transparent font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>

          <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
            <Command.Empty className="py-8 text-center font-mono text-[12px] text-[var(--text-muted)]">
              No matching commands or runs.
            </Command.Empty>

            <Command.Group
              heading="Simulations"
              className="px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
            >
              <Command.Item
                onSelect={() => {
                  onTriggerScenario("standard");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <Play className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                Run Chaos Simulation: 1. Hallucinating Agent
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  onTriggerScenario("human_conflict");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <Play className="h-3.5 w-3.5 text-[#F59E0B]" strokeWidth={1.5} />
                Run Chaos Simulation: 2. Human-Edit Conflict
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  onTriggerScenario("race_condition");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <Play className="h-3.5 w-3.5 text-[#EF4444]" strokeWidth={1.5} />
                Run Chaos Simulation: 3. Multi-Agent Race Condition
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  onTriggerScenario("rug_pull");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[#EF4444] aria-selected:bg-[var(--bg-hover)]"
              >
                <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.5} />
                Trigger MCP Rug Pull (4. Schema Poisoning)
              </Command.Item>
            </Command.Group>

            {activeRunId && (
              <Command.Group
                heading={`Active Run (${activeRunId})`}
                className="mt-1 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                <Command.Item
                  onSelect={() => {
                    onVerifyChain();
                    onOpenChange(false);
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                  Verify Ed25519 Receipt Chain
                </Command.Item>
                <Command.Item
                  onSelect={() => {
                    onOpenChange(false);
                    onRequestRollback();
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[#EF4444] aria-selected:bg-[var(--bg-hover)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Rollback Run ({activeRunId})
                </Command.Item>
                <Command.Item
                  onSelect={() => copyCli(`recourse rollback ${activeRunId}`)}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 font-mono text-[12px] text-[var(--text-secondary)] aria-selected:bg-[var(--bg-hover)]"
                >
                  <span className="flex items-center gap-2">
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                    recourse rollback {activeRunId}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">CLI</span>
                </Command.Item>
                <Command.Item
                  onSelect={() => copyCli(`recourse verify ${activeRunId}`)}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 font-mono text-[12px] text-[var(--text-secondary)] aria-selected:bg-[var(--bg-hover)]"
                >
                  <span className="flex items-center gap-2">
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                    recourse verify {activeRunId}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">CLI</span>
                </Command.Item>
              </Command.Group>
            )}

            {stagedTransactions.length > 0 && (
              <Command.Group
                heading="Staging Queue"
                className="mt-1 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                {stagedTransactions.map((tx) => (
                  <React.Fragment key={tx.id}>
                    <Command.Item
                      onSelect={() => {
                        onApproveStaged(tx.id);
                        onOpenChange(false);
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[#10B981] aria-selected:bg-[var(--bg-hover)]"
                    >
                      <span className="flex items-center gap-2">
                        <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        Approve {tx.tool_name} ({tx.id})
                      </span>
                      <span className="font-mono text-[11px]">{tx.run_id}</span>
                    </Command.Item>
                    <Command.Item
                      onSelect={() => {
                        onRejectStaged(tx.id);
                        onOpenChange(false);
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[#EF4444] aria-selected:bg-[var(--bg-hover)]"
                    >
                      <span className="flex items-center gap-2">
                        <XCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        Reject {tx.tool_name} ({tx.id})
                      </span>
                      <span className="font-mono text-[11px]">{tx.run_id}</span>
                    </Command.Item>
                  </React.Fragment>
                ))}
              </Command.Group>
            )}

            <Command.Group
              heading="Navigation"
              className="mt-1 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
            >
              <Command.Item
                onSelect={() => {
                  onChangeSection("runs");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <ListChecks className="h-3.5 w-3.5" strokeWidth={1.5} />
                View Runs Waterfall
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  onChangeSection("lock");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <Lock className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                Verify Schema Lock (recourse.lock)
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  onChangeSection("policy");
                  onOpenChange(false);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-[4px] px-2.5 py-2 text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
              >
                <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                View Policy (recourse.toml)
              </Command.Item>
            </Command.Group>

            {runs.length > 0 && (
              <Command.Group
                heading="Switch Run"
                className="mt-1 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                {runs.map((r) => (
                  <Command.Item
                    key={r.id}
                    onSelect={() => {
                      onSelectRun(r.id);
                      onChangeSection("runs");
                      onOpenChange(false);
                    }}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 font-mono text-[12px] text-[var(--text-primary)] aria-selected:bg-[var(--bg-hover)]"
                  >
                    <span>
                      {r.id} · {r.agent_id}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {r.status}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
