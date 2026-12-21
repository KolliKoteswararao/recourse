"use client";

import React, { useState } from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";
import type { TransactionRecord } from "@/lib/types";
import { LaneBadge } from "./StatusPill";

interface RollbackModalProps {
  open: boolean;
  runId: string;
  reversibleSteps: TransactionRecord[];
  stagedSteps: TransactionRecord[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (force: boolean) => void;
}

export function RollbackModal({
  open,
  runId,
  reversibleSteps,
  stagedSteps,
  busy,
  onCancel,
  onConfirm,
}: RollbackModalProps) {
  const [force, setForce] = useState(false);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
          <div className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-[#EF4444]" strokeWidth={1.5} />
            <span className="text-[13px] font-medium tracking-tight text-[var(--text-primary)]">
              Confirm LIFO Rollback
            </span>
            <span className="font-mono text-[12px] text-[var(--text-muted)]">
              {runId}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[4px] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="space-y-3 p-4">
          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
            Recourse will unwind committed L1 mutations in strict reverse execution
            order (LIFO), verifying live ETag preconditions before each step.
          </p>

          <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
            <div className="border-b border-[var(--border-hairline)] px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              Unwind Stack ({reversibleSteps.length} L1 steps · {stagedSteps.length} L2 staged abort)
            </div>
            {reversibleSteps.length === 0 ? (
              <div className="px-3 py-3 font-mono text-[12px] text-[var(--text-muted)]">
                No committed L1 mutations remaining to unwind.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {reversibleSteps.map((tx, idx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between px-3 py-2 text-[12px]"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        #{idx + 1}
                      </span>
                      <LaneBadge lane={tx.lane} />
                      <span className="font-mono text-[var(--text-primary)]">
                        {tx.compensator_json?.undo_tool ?? `undo(${tx.tool_name})`}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                      seq {tx.seq_no} · {tx.resource_key ?? tx.id}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <label className="flex cursor-pointer items-start gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
            <input
              type="checkbox"
              checked={force}
              onChange={(e) => setForce(e.target.checked)}
              className="mt-0.5 accent-[#EF4444]"
            />
            <div className="text-[12px]">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <AlertTriangle className="h-3.5 w-3.5 text-[#F59E0B]" strokeWidth={1.5} />
                Override external ETag conflict checks (--force)
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Leave unchecked to halt cleanly with CONFLICT if a human edited a record.
              </p>
            </div>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-[4px] border border-[var(--border-hairline)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(force)}
            disabled={busy}
            className="rounded-[4px] border border-[#EF4444]/50 bg-[#EF4444]/15 px-3 py-1.5 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/25 disabled:opacity-50"
          >
            {busy ? "Unwinding LIFO..." : "Execute LIFO Rollback"}
          </button>
        </div>
      </div>
    </div>
  );
}
