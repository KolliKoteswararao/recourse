"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy, ShieldAlert, ShieldCheck, Terminal } from "lucide-react";
import {
  buildSigningMessage,
  verifyReceiptChainInBrowser,
  type BrowserVerificationResult,
} from "@/lib/crypto";
import type { Receipt, TransactionRecord } from "@/lib/types";
import { CodeBlock } from "./CodeBlock";
import { LaneBadge, StatusBadge } from "./StatusPill";

type InspectorTab = "diff" | "receipt" | "compensator";

interface ForensicInspectorProps {
  tx: TransactionRecord | null;
  receipt: Receipt | null;
  allTransactions: TransactionRecord[];
  allReceipts: Receipt[];
}

interface DiffLine {
  kind: "context" | "removed" | "added";
  lineNo: string;
  text: string;
}

function buildLineDiff(beforeObj: unknown, afterObj: unknown): DiffLine[] {
  const beforeLines = JSON.stringify(beforeObj ?? {}, null, 2).split("\n");
  const afterLines = JSON.stringify(afterObj ?? {}, null, 2).split("\n");
  const out: DiffLine[] = [];
  const maxLen = Math.max(beforeLines.length, afterLines.length);

  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a && b !== undefined) {
      out.push({ kind: "context", lineNo: String(i + 1), text: b });
    } else {
      if (b !== undefined) {
        out.push({ kind: "removed", lineNo: String(i + 1), text: b });
      }
      if (a !== undefined) {
        out.push({ kind: "added", lineNo: String(i + 1), text: a });
      }
    }
  }
  return out;
}

function CopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
    >
      {copied ? (
        <Check className="h-3 w-3 text-[#10B981]" strokeWidth={1.5} />
      ) : (
        <Copy className="h-3 w-3" strokeWidth={1.5} />
      )}
      {label ?? (copied ? "Copied" : "Copy")}
    </button>
  );
}

export function ForensicInspector({
  tx,
  receipt,
  allTransactions,
  allReceipts,
}: ForensicInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("diff");
  const [browserVerify, setBrowserVerify] =
    useState<BrowserVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);

  const rollbackInfo = useMemo(() => {
    if (!tx?.after_result_json) return null;
    const nested = tx.after_result_json.rollback as
      | Record<string, unknown>
      | undefined;
    if (nested && typeof nested === "object") return nested;
    if (tx.after_result_json.rolled_back === true) return tx.after_result_json;
    return null;
  }, [tx]);

  const diffLines = useMemo(() => {
    if (!tx || tx.lane === "L0") return [];
    const beforeState =
      tx.before_snapshot_json?.row ?? tx.before_snapshot_json ?? {};
    const afterState =
      tx.after_result_json?.row ??
      tx.after_result_json?.ticket ??
      tx.after_result_json?.live_state ??
      tx.after_result_json ??
      tx.request_json;
    return buildLineDiff(beforeState, afterState);
  }, [tx]);

  const handleVerifyInBrowser = async () => {
    setVerifying(true);
    try {
      const res = await verifyReceiptChainInBrowser(allReceipts, allTransactions);
      setBrowserVerify(res);
    } finally {
      setVerifying(false);
    }
  };

  if (!tx) {
    return (
      <aside className="flex w-full min-w-0 shrink-0 flex-col overflow-x-hidden border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] xl:h-full xl:w-[380px] xl:border-t-0 xl:border-l 2xl:w-[440px]">
        <div className="flex h-11 items-center border-b border-[var(--border-hairline)] px-4">
          <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            Forensic Inspector
          </span>
        </div>
        <div className="flex flex-1 items-center justify-center p-6 text-center font-mono text-[12px] text-[var(--text-muted)]">
          Select a transaction row or DAG node to inspect state diffs, Ed25519
          receipts, and compensator payloads.
        </div>
      </aside>
    );
  }

  const signingMsg = receipt ? buildSigningMessage(receipt) : null;

  return (
    <aside className="flex w-full min-w-0 shrink-0 flex-col overflow-x-hidden border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] xl:h-full xl:w-[380px] xl:border-t-0 xl:border-l 2xl:w-[440px]">
      {/* Inspector Header */}
      <div className="border-b border-[var(--border-hairline)] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              seq {tx.seq_no}
            </span>
            <LaneBadge lane={tx.lane} />
            <span className="font-mono text-[13px] font-medium text-[var(--text-primary)]">
              {tx.tool_name}
            </span>
          </div>
          <StatusBadge status={tx.status} />
        </div>
        <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-[var(--text-muted)]">
          <span className="truncate">{tx.id}</span>
          <span className="tabular-nums">{tx.latency_ms} ms</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2">
        {(
          [
            { id: "diff", label: "Diff" },
            { id: "receipt", label: "Receipt" },
            { id: "compensator", label: "Compensator" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`relative border-b-2 px-3.5 py-2.5 text-[12px] font-medium transition-colors ${
              tab === item.id
                ? "border-[var(--focus-ring)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      <div className="flex-1 select-text overflow-y-auto p-4 pb-6">
        {tab === "diff" && (
          <div className="space-y-4">
            {tx.status === "CONFLICT" && (
              <div className="rounded-[4px] border border-[#EF4444]/40 bg-[#EF4444]/10 p-3">
                <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-[#EF4444]">
                  <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.5} />
                  EXTERNAL ETAG CONFLICT DETECTED
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  Live resource state diverged from the recorded ETag. Recourse
                  halted cleanly to avoid overwriting external or human edits.
                </p>
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                  {tx.lane === "L0"
                    ? "Captured Read Snapshot (ETag)"
                    : "State Delta (Before / After)"}
                </span>
                {tx.resource_key && (
                  <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                    {tx.resource_key}
                  </span>
                )}
              </div>

              {tx.lane === "L0" ? (
                <div className="space-y-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  {tx.resource_etag && (
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2 font-mono text-[10.5px]">
                      <span className="truncate text-[var(--text-secondary)]">
                        <span className="text-[var(--text-muted)]">etag: </span>
                        {tx.resource_etag}
                      </span>
                      <CopyButton value={tx.resource_etag} />
                    </div>
                  )}
                  <CodeBlock
                    code={JSON.stringify(
                      tx.after_result_json?.row ??
                        tx.after_result_json?.ticket ??
                        tx.after_result_json ??
                        {},
                      null,
                      2
                    )}
                    lang="json"
                  />
                </div>
              ) : (
                <div className="select-text overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pb-2 font-mono text-[12px]">
                  {diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`flex items-start px-2 py-0.5 tabular-nums ${
                        line.kind === "removed"
                          ? "bg-[#EF4444]/12 text-[#EF4444]"
                          : line.kind === "added"
                          ? "bg-[#10B981]/12 text-[#10B981]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="w-7 shrink-0 select-none text-[11px] text-[var(--text-muted)]">
                        {line.lineNo}
                      </span>
                      <span className="w-4 shrink-0 select-none">
                        {line.kind === "removed"
                          ? "-"
                          : line.kind === "added"
                          ? "+"
                          : " "}
                      </span>
                      <span className="whitespace-pre-wrap break-all">
                        {line.text}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {tx.status === "ROLLED_BACK" && rollbackInfo && (
              <div className="rounded-[4px] border border-[#10B981]/30 bg-[#10B981]/8 p-3">
                <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-[#10B981]">
                  <span>LIFO Rollback Restoration</span>
                  <span>
                    undo: {String(rollbackInfo.undo_tool ?? "compensator")}
                  </span>
                </div>
                <div className="mt-2">
                  <CodeBlock
                    code={JSON.stringify(
                      rollbackInfo.undo_result ?? rollbackInfo,
                      null,
                      2
                    )}
                    lang="json"
                  />
                </div>
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                  Request Arguments
                </span>
                <CopyButton value={JSON.stringify(tx.request_json, null, 2)} />
              </div>
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                <CodeBlock
                  code={JSON.stringify(tx.request_json, null, 2)}
                  lang="json"
                />
              </div>
            </div>

            {tx.after_result_json && (
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                      Execution Outcome Payload
                    </span>
                    {(tx.redacted_count ?? 0) > 0 && (
                      <span
                        title={
                          tx.redacted_types && tx.redacted_types.length > 0
                            ? `Redacted types: ${tx.redacted_types.join(", ")}`
                            : "Sensitive values redacted before returning to caller and persisting to SQLite"
                        }
                        className="inline-flex items-center gap-1 rounded-[4px] border border-[#10B981]/35 bg-[#10B981]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#10B981] tabular-nums"
                      >
                        <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
                        DLP · {tx.redacted_count}{" "}
                        {tx.redacted_count === 1 ? "SECRET" : "SECRETS"} REDACTED
                        {tx.redacted_types && tx.redacted_types.length > 0
                          ? ` (${tx.redacted_types.join(", ")})`
                          : ""}
                      </span>
                    )}
                  </div>
                  <CopyButton
                    value={JSON.stringify(tx.after_result_json, null, 2)}
                  />
                </div>
                <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <CodeBlock
                    code={JSON.stringify(tx.after_result_json, null, 2)}
                    lang="json"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "receipt" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
              <div>
                <div className="text-[12px] font-medium text-[var(--text-primary)]">
                  Client-Side WebCrypto Verification
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Independently validates SHA-256 chain & Ed25519 signatures.
                </div>
              </div>
              <button
                type="button"
                onClick={handleVerifyInBrowser}
                disabled={verifying || allReceipts.length === 0}
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#10B981]" strokeWidth={1.5} />
                {verifying ? "Verifying..." : "Verify in Browser"}
              </button>
            </div>

            {browserVerify && (
              <div
                className={`rounded-[4px] border p-3 font-mono text-[11px] ${
                  browserVerify.report.valid
                    ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                    : "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
                }`}
              >
                <div className="font-medium">
                  {browserVerify.report.valid
                    ? `WEBCRYPTO ED25519 VERIFIED (${browserVerify.report.checked_count} receipts)`
                    : `CHAIN BROKEN AT SEQ ${browserVerify.report.broken_at_seq}: ${browserVerify.report.failure_reason}`}
                </div>
              </div>
            )}

            {receipt ? (
              <div className="space-y-3">
                {[
                  { label: "receipt_id", value: receipt.id },
                  { label: "seq_no", value: String(receipt.seq_no) },
                  { label: "policy_hash", value: receipt.policy_hash },
                  { label: "prev_hash", value: receipt.prev_hash },
                  { label: "payload_hash", value: receipt.payload_hash },
                  { label: "public_key (Ed25519)", value: receipt.public_key },
                  {
                    label: "signature_ed25519",
                    value: receipt.signature_ed25519,
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                        {row.label}
                      </span>
                      <CopyButton value={row.value} />
                    </div>
                    <div className="mt-1 break-all font-mono text-[11px] text-[var(--text-primary)] tabular-nums">
                      {row.value}
                    </div>
                  </div>
                ))}

                {signingMsg && (
                  <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Signed Canonical Envelope
                    </div>
                    <div className="mt-1 break-all font-mono text-[11px] text-[var(--text-secondary)]">
                      {signingMsg}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 font-mono text-[12px] text-[var(--text-muted)]">
                No receipt emitted yet for this transaction.
              </div>
            )}
          </div>
        )}

        {tab === "compensator" && (
          <div className="space-y-4">
            <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Idempotency & Concurrency Precondition
              </div>
              <dl className="mt-2 space-y-2 font-mono text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-muted)]">idempotency_key</dt>
                  <dd className="truncate text-[var(--text-primary)]">
                    {tx.idempotency_key}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-muted)]">resource_key</dt>
                  <dd className="truncate text-[var(--text-primary)]">
                    {tx.resource_key ?? "none"}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-muted)]">after_etag</dt>
                  <dd className="truncate text-[var(--text-primary)]">
                    {tx.resource_etag
                      ? `${tx.resource_etag.slice(0, 20)}...`
                      : "none"}
                  </dd>
                </div>
              </dl>
            </div>

            {tx.compensator_json ? (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                    Paired LIFO Undo Payload
                  </span>
                  <CopyButton
                    value={JSON.stringify(tx.compensator_json, null, 2)}
                  />
                </div>
                <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <CodeBlock
                    code={JSON.stringify(tx.compensator_json, null, 2)}
                    lang="json"
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 font-mono text-[12px] text-[var(--text-muted)]">
                {tx.lane === "L0"
                  ? "L0 read transactions are side-effect free and require no compensator."
                  : tx.lane === "L2"
                  ? "L2 staged actions hold execution until human approval — zero side effects until approved."
                  : tx.lane === "L3"
                  ? "L3 blocked calls are rejected before reaching upstream."
                  : "No compensator registered for this transaction."}
              </div>
            )}

            <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                <Terminal className="h-3.5 w-3.5" strokeWidth={1.5} />
                CLI Equivalent
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)]">
                <span className="truncate">
                  recourse rollback {tx.run_id}
                </span>
                <CopyButton value={`recourse rollback ${tx.run_id}`} />
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
