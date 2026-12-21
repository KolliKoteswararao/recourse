import React from "react";
import type { Lane, RunStatus, TxStatus } from "@/lib/types";

export function statusDotColor(status: RunStatus | TxStatus | string): string {
  switch (status) {
    case "COMMITTED":
    case "APPROVED":
    case "ACTIVE":
      return "bg-[#10B981]";
    case "STAGED":
    case "PENDING":
      return "bg-[#F59E0B]";
    case "BLOCKED":
    case "CONFLICT":
    case "UNRESOLVED":
    case "FAILED":
      return "bg-[#EF4444]";
    case "ROLLED_BACK":
    case "REJECTED":
    default:
      return "bg-[#71717A]";
  }
}

export function statusTextColor(status: RunStatus | TxStatus | string): string {
  switch (status) {
    case "COMMITTED":
    case "APPROVED":
      return "text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10";
    case "STAGED":
    case "PENDING":
      return "text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10";
    case "BLOCKED":
    case "CONFLICT":
    case "UNRESOLVED":
    case "FAILED":
      return "text-[#EF4444] border-[#EF4444]/30 bg-[#EF4444]/10";
    case "ROLLED_BACK":
    case "REJECTED":
    case "ACTIVE":
    default:
      return "text-[var(--text-secondary)] border-[var(--border-hairline)] bg-[var(--bg-elevated)]";
  }
}

export function StatusBadge({ status }: { status: RunStatus | TxStatus | string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-tight tabular-nums ${statusTextColor(
        status
      )}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${statusDotColor(status)}`} />
      {status}
    </span>
  );
}

const LANE_META: Record<Lane, { label: string; tooltip: string; style: string }> = {
  L0: {
    label: "L0 Read",
    tooltip: "Read-only pass-through; records ETag snapshot for concurrency checks.",
    style: "text-[#71717A] border-[#71717A]/30 bg-[#71717A]/10",
  },
  L1: {
    label: "L1 Reversible",
    tooltip: "Reversible write; snapshots before-state and pushes LIFO undo action.",
    style: "text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10",
  },
  L2: {
    label: "L2 Approval",
    tooltip: "Irreversible write staged via MCP input_required until human approval.",
    style: "text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10",
  },
  L3: {
    label: "L3 Blocked",
    tooltip: "Prohibited by policy or blast-radius cap; hidden from tools/list.",
    style: "text-[#EF4444] border-[#EF4444]/30 bg-[#EF4444]/10",
  },
};

export function LaneBadge({ lane }: { lane: Lane }) {
  const meta = LANE_META[lane];
  return (
    <span
      title={meta.tooltip}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-[4px] border px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums ${meta.style}`}
    >
      {meta.label}
    </span>
  );
}
