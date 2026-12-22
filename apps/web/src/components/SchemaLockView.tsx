"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  EyeOff,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { Lane, LockfileOverview, SchemaAlertRecord } from "@/lib/types";
import { CodeBlock } from "./CodeBlock";
import { LaneBadge } from "./StatusPill";

interface SchemaLockViewProps {
  overview: LockfileOverview;
  busy: boolean;
  onTriggerRugPull: () => void;
  onVerifyLockfile: () => void;
  onResetUpstream: () => void;
  onApproveAlert: (alertId: string) => void;
}

export function SchemaLockView({
  overview,
  busy,
  onTriggerRugPull,
  onVerifyLockfile,
  onResetUpstream,
  onApproveAlert,
}: SchemaLockViewProps) {
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(
    overview.alerts[0]?.id ?? null
  );
  const [confirmApproveId, setConfirmApproveId] = useState<string | null>(null);

  const activeAlerts = useMemo(
    () => overview.alerts.filter((a) => a.status === "BLOCKED"),
    [overview.alerts]
  );

  const selectedAlert: SchemaAlertRecord | null = useMemo(() => {
    if (selectedAlertId) {
      const match = overview.alerts.find((a) => a.id === selectedAlertId);
      if (match) return match;
    }
    return activeAlerts[0] ?? overview.alerts[0] ?? null;
  }, [overview.alerts, activeAlerts, selectedAlertId]);

  const blockedReceipt = selectedAlert?.receipt_id
    ? overview.receipts_by_id[selectedAlert.receipt_id] ?? null
    : null;

  const isQuarantined = overview.status === "RUG_PULL_QUARANTINED";

  return (
    <div className="space-y-4 p-5">
      {/* Top Architectural Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-[var(--text-primary)]" strokeWidth={1.5} />
            <h1 className="text-[14px] font-semibold tracking-tight">
              MCP Schema Lock ({overview.lockfile_path})
            </h1>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 font-mono text-[10px] font-medium ${
              isQuarantined
                ? "border-[#EF4444]/40 bg-[#EF4444]/12 text-[#EF4444]"
                : "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
            }`}
          >
            {isQuarantined ? (
              <ShieldAlert className="h-3 w-3" strokeWidth={1.5} />
            ) : (
              <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
            )}
            {isQuarantined
              ? "RUG PULL QUARANTINED"
              : "LOCKED · SHA-256 VERIFIED"}
          </span>

          <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
            <span>pinned: {overview.pinned_tools.length}</span>
            <span className="text-[var(--text-muted)]">·</span>
            <span>
              stripped L3: {overview.stripped_l3_tools.length}
            </span>
            <span className="text-[var(--text-muted)]">·</span>
            <span>mode: {overview.block_mode}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onVerifyLockfile}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
            Verify Lockfile
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onTriggerRugPull}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/10 px-2.5 py-1 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/20 disabled:opacity-50"
          >
            <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.5} />
            Simulate Rug Pull
          </button>
        </div>
      </div>

      {/* Selected Alert — Word-Level Red/Green Diff */}
      {selectedAlert && (
        <div
          className={`overflow-hidden rounded-[6px] border ${
            selectedAlert.status === "BLOCKED"
              ? "border-[#EF4444]/45 bg-[var(--bg-surface)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-surface)]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  selectedAlert.status === "BLOCKED"
                    ? "border-[#EF4444]/40 bg-[#EF4444]/12 text-[#EF4444]"
                    : selectedAlert.status === "APPROVED"
                    ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                {selectedAlert.alert_type} · {selectedAlert.status}
              </span>
              <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                {selectedAlert.server_name}/{selectedAlert.tool_name}
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {selectedAlert.id}
              </span>
            </div>

            {selectedAlert.diff_json?.suspicious_flags?.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedAlert.diff_json.suspicious_flags.map((flag) => (
                  <span
                    key={flag}
                    className="rounded-[4px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#F59E0B]"
                  >
                    {flag}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4 p-4">
            <div className="grid grid-cols-1 gap-2 font-mono text-[11px] sm:grid-cols-2">
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Pinned Hash
                </div>
                <div className="mt-0.5 truncate text-[#10B981] tabular-nums">
                  {selectedAlert.pinned_hash ?? "unpinned"}
                </div>
              </div>
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Incoming Hash (Blocked)
                </div>
                <div className="mt-0.5 truncate text-[#EF4444] tabular-nums">
                  {selectedAlert.incoming_hash}
                </div>
              </div>
            </div>

            {/* Word-Level Description Diff */}
            {selectedAlert.diff_json?.description_diff && (
              <div>
                <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Word-Level Description Diff (Never Sent to LLM Context)
                </div>
                <div className="select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 pb-2 font-mono text-[12px] leading-relaxed">
                  {selectedAlert.diff_json.description_diff.map((tok, idx) => (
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
              </div>
            )}

            {/* Non-description field diff fallback */}
            {!selectedAlert.diff_json?.description_diff && (
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                <CodeBlock
                  code={JSON.stringify(selectedAlert.incoming_schema_json, null, 2)}
                  lang="json"
                />
              </div>
            )}

            {/* Signed Ed25519 Block Receipt */}
            {blockedReceipt && (
              <div className="select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 pb-2 font-mono text-[11px]">
                <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  <span>Ed25519 Block Receipt ({blockedReceipt.id})</span>
                  <span className="text-[#10B981]">SIGNED EVIDENCE</span>
                </div>
                <div className="mt-1.5 space-y-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
                  <div className="truncate">
                    <span className="text-[var(--text-muted)]">payload_hash: </span>
                    {blockedReceipt.payload_hash}
                  </div>
                  <div className="truncate text-[#10B981]">
                    <span className="text-[var(--text-muted)]">signature:    </span>
                    {blockedReceipt.signature_ed25519}
                  </div>
                </div>
              </div>
            )}

            {/* Alert Action Bar */}
            {selectedAlert.status === "BLOCKED" && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onResetUpstream}
                  className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#10B981]/45 bg-[#10B981]/12 px-3 py-1.5 text-[12px] font-medium text-[#10B981] hover:bg-[#10B981]/20 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Keep Quarantined &amp; Reset Upstream
                </button>

                {confirmApproveId === selectedAlert.id ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfirmApproveId(null);
                        onApproveAlert(selectedAlert.id);
                      }}
                      className="rounded-[4px] border border-[#EF4444]/50 bg-[#EF4444]/18 px-3 py-1.5 text-[12px] font-medium text-[#EF4444] hover:bg-[#EF4444]/25"
                    >
                      Confirm Re-Pin Hash
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmApproveId(null)}
                      className="rounded-[4px] border border-[var(--border-hairline)] px-2 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmApproveId(selectedAlert.id)}
                    className="rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    Approve &amp; Re-Pin Hash
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Split Grid: Pinned Tools + Stripped L3 Tools / Alert History */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="select-text overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] pb-2 xl:col-span-8">
          <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Pinned Tool Schemas (recourse.lock)
          </div>
          <table className="w-full border-collapse text-left font-mono text-[11px]">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                <th className="px-3 py-2">Tool</th>
                <th className="px-3 py-2">Lane</th>
                <th className="px-3 py-2">SHA-256 Pin</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Pinned At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] tabular-nums">
              {overview.pinned_tools.map((tool) => {
                const lane = (overview.tool_lanes[tool.tool_name] ?? "L0") as Lane;
                const quarantined = activeAlerts.some(
                  (a) =>
                    a.server_name === tool.server &&
                    a.tool_name === tool.tool_name
                );
                return (
                  <tr
                    key={`${tool.server}:${tool.tool_name}`}
                    className="hover:bg-[var(--bg-elevated)]"
                  >
                    <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                      {tool.server}/{tool.tool_name}
                    </td>
                    <td className="px-3 py-2">
                      <LaneBadge lane={lane} />
                    </td>
                    <td className="px-3 py-2 text-[var(--text-secondary)]">
                      {tool.sha256.slice(0, 16)}…
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[10px] ${
                          quarantined
                            ? "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
                            : "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            quarantined ? "bg-[#EF4444]" : "bg-[#10B981]"
                          }`}
                        />
                        {quarantined ? "QUARANTINED" : "VERIFIED"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right text-[var(--text-muted)]">
                      {tool.pinned_at.slice(0, 19).replace("T", " ")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="space-y-4 xl:col-span-4">
          {/* Stripped L3 Tools Card */}
          <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
            <div className="flex items-center gap-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              <EyeOff className="h-3.5 w-3.5" strokeWidth={1.5} />
              Stripped From LLM Context (L3)
            </div>
            <div className="divide-y divide-[var(--border-hairline)]">
              {overview.stripped_l3_tools.length === 0 ? (
                <div className="px-3.5 py-3 font-mono text-[11px] text-[var(--text-muted)]">
                  No L3 tools stripped in latest discovery call.
                </div>
              ) : (
                overview.stripped_l3_tools.map((s) => (
                  <div
                    key={`${s.server}:${s.tool_name}`}
                    className="space-y-1 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[12px] font-medium text-[#EF4444] line-through">
                        {s.server}/{s.tool_name}
                      </span>
                      <LaneBadge lane="L3" />
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {s.reason}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Alert History */}
          {overview.alerts.length > 0 && (
            <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Schema Alert History ({overview.alerts.length})
              </div>
              <div className="divide-y divide-[var(--border-hairline)]">
                {overview.alerts.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setSelectedAlertId(a.id)}
                    className={`flex w-full items-center justify-between px-3.5 py-2 text-left font-mono text-[11px] transition-colors ${
                      selectedAlert?.id === a.id
                        ? "bg-[var(--bg-hover)]"
                        : "hover:bg-[var(--bg-elevated)]"
                    }`}
                  >
                    <span className="truncate text-[var(--text-primary)]">
                      {a.tool_name}
                    </span>
                    <span
                      className={
                        a.status === "BLOCKED"
                          ? "text-[#EF4444]"
                          : a.status === "APPROVED"
                          ? "text-[#10B981]"
                          : "text-[var(--text-muted)]"
                      }
                    >
                      {a.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
