"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, Check, Copy, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  GENESIS_HASH,
  computeReceiptChainHash,
  createWebCryptoSigner,
  verifyReceiptChainInBrowser,
} from "@/lib/crypto";
import type { Receipt, TransactionRecord, VerificationReport } from "@/lib/types";
import { DraggableScrollArea } from "./DraggableScrollArea";

export function ArchitectureDiagram() {
  return (
    <div className="bg-transparent md:rounded-[6px] md:border md:border-[var(--border-hairline)] md:bg-[var(--bg-surface)] md:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
          Two-Stage Trust Boundary (MCP 2026-07-28 / 2025-11-25)
        </span>
        <span className="font-mono text-[11px] text-[var(--text-secondary)]">
          Stage 1: Discovery Gate · Stage 2: Execution Gate
        </span>
      </div>

      {/* Vertical Mobile Flow (<md) */}
      <div className="flex flex-col items-stretch gap-1.5 font-mono md:hidden">
        <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-center">
          <div className="text-[9.5px] uppercase tracking-wider text-[var(--text-muted)]">
            Reasoning Client
          </div>
          <div className="mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
            AI Agent
          </div>
          <div className="text-[10.5px] text-[var(--text-secondary)]">
            Claude · Cursor · LangGraph
          </div>
        </div>

        <div className="flex items-center justify-center gap-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
          <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>MCP</span>
        </div>

        <div className="space-y-2 rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3">
          <div className="text-center text-[10px] font-semibold uppercase tracking-wider text-[var(--text-primary)]">
            Recourse Proxy · recourse.toml + recourse.lock
          </div>

          <div className="rounded-[4px] border border-[#10B981]/35 bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-semibold text-[#10B981]">
                STAGE 1 · Discovery Gate
              </span>
              <span className="text-[var(--text-muted)]">tools/list</span>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 text-[10px]">
              <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-1.5 text-[#10B981]">
                recourse.lock Pinning
              </div>
              <div className="rounded-[3px] bg-[var(--bg-canvas)] px-2 py-1.5 text-[#EF4444]">
                L3 Tool Stripping
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-1.5 text-[9.5px] text-[var(--text-muted)]">
            <ArrowDown className="h-3 w-3" strokeWidth={1.75} />
            <span>PINNED</span>
          </div>

          <div className="rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-semibold text-[#F59E0B]">
                STAGE 2 · Execution Gate
              </span>
              <span className="text-[var(--text-muted)]">tools/call</span>
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-center text-[10px]">
              <div className="rounded-[3px] bg-[var(--bg-canvas)] px-1.5 py-1.5 text-[var(--text-primary)]">
                SQLite WAL
              </div>
              <div className="rounded-[3px] bg-[var(--bg-canvas)] px-1.5 py-1.5 text-[#10B981]">
                ETag Undo
              </div>
              <div className="rounded-[3px] bg-[var(--bg-canvas)] px-1.5 py-1.5 text-[#F59E0B]">
                Ed25519
              </div>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[9.5px]">
              <span className="text-[#71717A]">L0 Read</span>
              <span className="text-[#10B981]">L1 Write</span>
              <span className="text-[#F59E0B]">L2 Stage</span>
              <span className="text-[#EF4444]">L3 Block</span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-center gap-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
          <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>SAFE</span>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-center text-[10px]">
          <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-2 text-[var(--text-primary)]">
            Postgres
          </div>
          <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-2 text-[var(--text-primary)]">
            MCP / CRM
          </div>
          <div className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-2 text-[var(--text-primary)]">
            Stripe
          </div>
        </div>
      </div>

      {/* Horizontal Desktop SVG Diagram (md+) */}
      <DraggableScrollArea
        ariaLabel="Scrollable two-stage trust boundary diagram"
        className="hidden overflow-x-auto pb-2 md:block md:cursor-default md:overflow-x-visible md:pb-0"
      >
        <svg
          viewBox="0 0 1120 206"
          preserveAspectRatio="xMidYMid meet"
          className="block h-auto w-full min-w-[680px] text-[var(--text-primary)] md:min-w-0"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          role="img"
          aria-label="Recourse two-stage trust boundary architecture diagram"
        >
        {/* Node 1: AI Agent */}
        <rect
          x="10"
          y="54"
          width="174"
          height="98"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="1"
          fill="var(--bg-canvas)"
        />
        <text
          x="97"
          y="78"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="9.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          REASONING CLIENT
        </text>
        <text
          x="97"
          y="101"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="13"
          fontWeight="600"
          fontFamily="var(--font-geist-sans), sans-serif"
        >
          AI Agent
        </text>
        <text
          x="97"
          y="121"
          textAnchor="middle"
          fill="var(--text-secondary)"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Claude · Cursor
        </text>
        <text
          x="97"
          y="136"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="9.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          LangGraph · Custom
        </text>

        {/* Connector 1 */}
        <line
          x1="184"
          y1="103"
          x2="218"
          y2="103"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.25"
        />
        <polygon points="218,99 226,103 218,107" fill="currentColor" fillOpacity="0.5" />
        <text
          x="205"
          y="94"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="9.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          MCP
        </text>

        {/* Outer Recourse Trust Boundary */}
        <rect
          x="228"
          y="12"
          width="664"
          height="182"
          rx="6"
          stroke="currentColor"
          strokeOpacity="0.28"
          strokeWidth="1"
          strokeDasharray="4 3"
          fill="var(--bg-elevated)"
        />
        <text
          x="244"
          y="30"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontWeight="600"
          fontFamily="var(--font-geist-mono), monospace"
        >
          RECOURSE PROXY · recourse.toml + recourse.lock
        </text>

        {/* Stage 1: Discovery Gate */}
        <rect
          x="244"
          y="40"
          width="214"
          height="140"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.4"
          strokeWidth="1"
          fill="var(--bg-surface)"
        />
        <text
          x="351"
          y="58"
          textAnchor="middle"
          fill="#10B981"
          fontSize="9.5"
          fontWeight="600"
          fontFamily="var(--font-geist-mono), monospace"
        >
          STAGE 1 · tools/list
        </text>
        <text
          x="351"
          y="74"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="12"
          fontWeight="600"
          fontFamily="var(--font-geist-sans), sans-serif"
        >
          Discovery Gate
        </text>

        <rect
          x="258"
          y="85"
          width="186"
          height="38"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.35"
          fill="var(--bg-canvas)"
        />
        <text
          x="351"
          y="101"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          recourse.lock
        </text>
        <text
          x="351"
          y="115"
          textAnchor="middle"
          fill="#10B981"
          fontSize="9"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SHA-256 Schema Pinning
        </text>

        <rect
          x="258"
          y="131"
          width="186"
          height="38"
          rx="4"
          stroke="#EF4444"
          strokeOpacity="0.35"
          fill="var(--bg-canvas)"
        />
        <text
          x="351"
          y="147"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L3 Tool Stripping
        </text>
        <text
          x="351"
          y="161"
          textAnchor="middle"
          fill="#EF4444"
          fontSize="9"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Hidden From LLM Context
        </text>

        {/* Internal Connector: Stage 1 -> Stage 2 */}
        <line
          x1="458"
          y1="110"
          x2="482"
          y2="110"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.25"
        />
        <polygon points="482,106 490,110 482,114" fill="currentColor" fillOpacity="0.5" />
        <text
          x="474"
          y="101"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="8.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          PINNED
        </text>

        {/* Stage 2: Execution Gate */}
        <rect
          x="492"
          y="40"
          width="384"
          height="140"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.32"
          strokeWidth="1"
          fill="var(--bg-surface)"
        />
        <text
          x="684"
          y="58"
          textAnchor="middle"
          fill="#F59E0B"
          fontSize="9.5"
          fontWeight="600"
          fontFamily="var(--font-geist-mono), monospace"
        >
          STAGE 2 · tools/call
        </text>
        <text
          x="684"
          y="74"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="12"
          fontWeight="600"
          fontFamily="var(--font-geist-sans), sans-serif"
        >
          Execution Gate
        </text>

        {/* Stage 2 Top Modules */}
        <rect
          x="506"
          y="85"
          width="112"
          height="38"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="562"
          y="101"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SQLite WAL
        </text>
        <text
          x="562"
          y="115"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="9"
          fontFamily="var(--font-geist-mono), monospace"
        >
          PENDING first
        </text>

        <rect
          x="628"
          y="85"
          width="112"
          height="38"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.4"
          fill="var(--bg-canvas)"
        />
        <text
          x="684"
          y="101"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          ETag Guard
        </text>
        <text
          x="684"
          y="115"
          textAnchor="middle"
          fill="#10B981"
          fontSize="9"
          fontFamily="var(--font-geist-mono), monospace"
        >
          LIFO Rollback
        </text>

        <rect
          x="750"
          y="85"
          width="112"
          height="38"
          rx="4"
          stroke="#F59E0B"
          strokeOpacity="0.4"
          fill="var(--bg-canvas)"
        />
        <text
          x="806"
          y="101"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="10.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Ed25519
        </text>
        <text
          x="806"
          y="115"
          textAnchor="middle"
          fill="#F59E0B"
          fontSize="9"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SHA-256 Chain
        </text>

        {/* Stage 2 Bottom Lane Strip */}
        <rect
          x="506"
          y="131"
          width="82"
          height="38"
          rx="4"
          stroke="#71717A"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="547"
          y="154"
          textAnchor="middle"
          fill="#71717A"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L0 READ
        </text>

        <rect
          x="598"
          y="131"
          width="82"
          height="38"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="639"
          y="154"
          textAnchor="middle"
          fill="#10B981"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L1 WRITE
        </text>

        <rect
          x="690"
          y="131"
          width="82"
          height="38"
          rx="4"
          stroke="#F59E0B"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="731"
          y="154"
          textAnchor="middle"
          fill="#F59E0B"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L2 STAGE
        </text>

        <rect
          x="782"
          y="131"
          width="82"
          height="38"
          rx="4"
          stroke="#EF4444"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="823"
          y="154"
          textAnchor="middle"
          fill="#EF4444"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L3 CAP
        </text>

        {/* Connector 3 */}
        <line
          x1="892"
          y1="103"
          x2="928"
          y2="103"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.25"
        />
        <polygon points="928,99 936,103 928,107" fill="currentColor" fillOpacity="0.5" />
        <text
          x="914"
          y="94"
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="9.5"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SAFE
        </text>

        {/* Right Node: Upstreams */}
        <rect
          x="938"
          y="36"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="1024"
          y="60"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          PostgreSQL / SQL
        </text>

        <rect
          x="938"
          y="84"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="1024"
          y="108"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          MCP Servers / CRM
        </text>

        <rect
          x="938"
          y="132"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="1024"
          y="156"
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Stripe / Payments
        </text>
        </svg>
      </DraggableScrollArea>
    </div>
  );
}

function middleEllipsis(value: string, head = 16, tail = 10): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function HashCopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0 select-text overflow-x-auto whitespace-nowrap pb-2">
        <span className="text-[var(--text-muted)]">{label}: </span>
        <span title={value}>{middleEllipsis(value)}</span>
      </div>
      <button
        type="button"
        onClick={() => {
          navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
        className="shrink-0 rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        title={`Copy ${label}`}
      >
        {copied ? (
          <Check className="h-3 w-3 text-[#10B981]" strokeWidth={1.5} />
        ) : (
          <Copy className="h-3 w-3" strokeWidth={1.5} />
        )}
      </button>
    </div>
  );
}

export function TamperTest() {
  const [originalTx1, setOriginalTx1] = useState<TransactionRecord | null>(null);
  const [tx2, setTx2] = useState<TransactionRecord | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [editableText, setEditableText] = useState<string>("");
  const [report, setReport] = useState<VerificationReport | null>(null);

  const initSample = async () => {
    const signer = await createWebCryptoSigner();
    const now = "2026-12-21T14:30:00.000Z";
    const t1: TransactionRecord = {
      id: "tx_01_cust42",
      run_id: "run_proof9",
      seq_no: 1,
      idempotency_key: "proof_1",
      tool_name: "update_row",
      lane: "L1",
      status: "COMMITTED",
      request_json: {
        table: "customers",
        id: "cust_42",
        values: { tier: "enterprise", plan_cents: 10000 },
      },
      before_snapshot_json: { row: { tier: "pro", plan_cents: 4900 } },
      after_result_json: { row: { tier: "enterprise", plan_cents: 10000 } },
      resource_key: "postgres:customers:cust_42",
      resource_etag: "7d3e9f10b2a4",
      compensator_json: null,
      latency_ms: 2,
      created_at: now,
    };
    const t2: TransactionRecord = {
      ...t1,
      id: "tx_02_tkt88",
      seq_no: 2,
      idempotency_key: "proof_2",
      tool_name: "create_ticket",
      request_json: { customer_id: "cust_42", priority: "high" },
      before_snapshot_json: null,
      after_result_json: { ticket_id: "tkt_8812" },
      resource_key: "tickets:cust_42",
      resource_etag: "a1c4f920e112",
    };

    const policyHash =
      "8f4c1a7e29d04b6a3c5f98e12b7d40a6c3e189f04d2a6b7c8e910f2a3b4c5d6e";
    const r1 = await signer.signTransaction(t1, 1, policyHash, GENESIS_HASH);
    const link1 = await computeReceiptChainHash(r1);
    const r2 = await signer.signTransaction(t2, 2, policyHash, link1);

    setOriginalTx1(t1);
    setTx2(t2);
    setReceipts([r1, r2]);
    setEditableText(JSON.stringify(t1.request_json, null, 2));

    const res = await verifyReceiptChainInBrowser([r1, r2], [t1, t2]);
    setReport(res.report);
  };

  useEffect(() => {
    void initSample();
  }, []);

  const handleEdit = async (nextText: string) => {
    setEditableText(nextText);
    if (!originalTx1 || !tx2 || receipts.length === 0) return;

    try {
      const parsedReq = JSON.parse(nextText) as Record<string, unknown>;
      const mutatedTx1: TransactionRecord = {
        ...originalTx1,
        request_json: parsedReq,
      };
      const res = await verifyReceiptChainInBrowser(receipts, [mutatedTx1, tx2]);
      setReport(res.report);
    } catch {
      setReport({
        valid: false,
        checked_count: 0,
        broken_at_seq: 1,
        failure_reason: "Invalid JSON payload: canonical SHA-256 verification aborted",
        head_hash: null,
      });
    }
  };

  return (
    <div className="overflow-hidden bg-transparent md:rounded-[6px] md:border md:border-[var(--border-hairline)] md:bg-[var(--bg-surface)]">
      <div className="flex flex-col gap-2.5 border-b border-[var(--border-hairline)] px-0 pb-3 md:flex-row md:flex-wrap md:items-center md:justify-between md:bg-[var(--bg-elevated)] md:px-4 md:py-2.5">
        <div className="min-w-0">
          <div className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--text-primary)]">
            Interactive Cryptographic Tamper Test
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
            Edit 1 character to break the Ed25519 + SHA-256 chain
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report && (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-2 py-1 font-mono text-[10.5px] font-medium ${
                report.valid
                  ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                  : "border-[#EF4444]/40 bg-[#EF4444]/12 text-[#EF4444]"
              }`}
            >
              {report.valid ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              )}
              {report.valid
                ? `VERIFIED (${report.checked_count}/2)`
                : "HASH CHAIN BROKEN"}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              const tampered = editableText.includes("10000")
                ? editableText.replace("10000", "99999")
                : editableText.replace(/\d+(?=\s*\n|\s*\})/, "99999");
              void handleEdit(tampered);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[#EF4444]/45 bg-[#EF4444]/10 px-2.5 py-1 font-mono text-[11px] font-medium text-[#EF4444] hover:bg-[#EF4444]/20"
          >
            <AlertTriangle className="h-3 w-3" strokeWidth={1.5} />
            Tamper 1 Byte
          </button>
          <button
            type="button"
            onClick={() => void initSample()}
            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Reset
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12">
        <div className="border-b border-[var(--border-hairline)] px-0 py-3 md:p-4 lg:col-span-6 lg:border-r lg:border-b-0">
          <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Transaction #1 Request JSON (Editable)
          </div>
          <textarea
            value={editableText}
            onChange={(e) => void handleEdit(e.target.value)}
            spellCheck={false}
            rows={8}
            className="w-full min-w-0 max-w-full overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--focus-ring)] focus:outline-none"
          />
        </div>

        <div className="flex min-w-0 flex-col justify-between px-0 py-3 md:bg-[var(--bg-canvas)] md:p-4 lg:col-span-6">
          <div className="min-w-0 space-y-2.5 font-mono text-[11px]">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              Live Browser WebCrypto Verification Report
            </div>
            <div
              className={`min-w-0 break-words rounded-[4px] border p-3 ${
                report?.valid
                  ? "border-[#10B981]/30 bg-[#10B981]/8 text-[#10B981]"
                  : "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]"
              }`}
            >
              {report?.valid
                ? "All canonical SHA-256 payload hashes, prev_hash chain links, and Ed25519 signatures match."
                : report?.failure_reason ?? "Verifying…"}
            </div>
            {receipts[0] && (
              <div className="min-w-0 space-y-2 overflow-x-auto rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[10.5px] text-[var(--text-secondary)]">
                <HashCopyRow
                  label="receipt_1.payload_hash"
                  value={receipts[0].payload_hash}
                />
                <HashCopyRow
                  label="receipt_1.sig_ed25519"
                  value={receipts[0].signature_ed25519}
                />
                <HashCopyRow
                  label="receipt_2.prev_hash"
                  value={receipts[1]?.prev_hash ?? ""}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
