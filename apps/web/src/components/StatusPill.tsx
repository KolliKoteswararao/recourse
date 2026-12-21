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

export function LaneBadge({ lane }: { lane: Lane }) {
  const styles: Record<Lane, string> = {
    L0: "text-[#71717A] border-[#71717A]/30 bg-[#71717A]/10",
    L1: "text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10",
    L2: "text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10",
    L3: "text-[#EF4444] border-[#EF4444]/30 bg-[#EF4444]/10",
  };
  return (
    <span
      className={`inline-flex items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${styles[lane]}`}
    >
      {lane}
    </span>
  );
}
