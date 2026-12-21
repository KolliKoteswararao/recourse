"use client";

import React, { useEffect, useState } from "react";
import { RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  GENESIS_HASH,
  computeReceiptChainHash,
  createWebCryptoSigner,
  verifyReceiptChainInBrowser,
} from "@/lib/crypto";
import type { Receipt, TransactionRecord, VerificationReport } from "@/lib/types";

export function ArchitectureDiagram() {
  return (
    <div className="overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
          Wire-Level Execution Pipeline (MCP 2026-07-28 / 2025-11-25)
        </span>
        <span className="font-mono text-[11px] text-[var(--text-secondary)]">
          WAL-first · ETag Guard · Ed25519
        </span>
      </div>

      <svg
        viewBox="0 0 880 180"
        className="w-full min-w-[640px] text-[var(--text-primary)]"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Recourse proxy architecture diagram"
      >
        {/* Left Node: AI Agent */}
        <rect
          x="12"
          y="42"
          width="172"
          height="96"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="1"
          fill="var(--bg-canvas)"
        />
        <text
          x="28"
          y="68"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          REASONING CLIENT
        </text>
        <text
          x="28"
          y="92"
          fill="var(--text-primary)"
          fontSize="13"
          fontWeight="600"
          fontFamily="var(--font-geist-sans), sans-serif"
        >
          AI Agent
        </text>
        <text
          x="28"
          y="112"
          fill="var(--text-secondary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Claude · Cursor · LangGraph
        </text>

        {/* Connector 1 */}
        <line
          x1="184"
          y1="90"
          x2="246"
          y2="90"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.25"
        />
        <polygon points="246,86 254,90 246,94" fill="currentColor" fillOpacity="0.5" />
        <text
          x="192"
          y="80"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          JSON-RPC
        </text>

        {/* Center Node: RECOURSE */}
        <rect
          x="256"
          y="18"
          width="368"
          height="144"
          rx="6"
          stroke="currentColor"
          strokeOpacity="0.38"
          strokeWidth="1.25"
          fill="var(--bg-elevated)"
        />
        <text
          x="274"
          y="42"
          fill="var(--text-primary)"
          fontSize="12"
          fontWeight="600"
          fontFamily="var(--font-geist-mono), monospace"
        >
          RECOURSE PROXY (recourse.toml)
        </text>

        {/* Inner modules */}
        <rect
          x="274"
          y="56"
          width="104"
          height="42"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.2"
          fill="var(--bg-surface)"
        />
        <text
          x="284"
          y="74"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SQLite WAL
        </text>
        <text
          x="284"
          y="89"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          PENDING first
        </text>

        <rect
          x="388"
          y="56"
          width="104"
          height="42"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.45"
          fill="var(--bg-surface)"
        />
        <text
          x="398"
          y="74"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          ETag Guard
        </text>
        <text
          x="398"
          y="89"
          fill="#10B981"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          LIFO + Conflict
        </text>

        <rect
          x="502"
          y="56"
          width="104"
          height="42"
          rx="4"
          stroke="#F59E0B"
          strokeOpacity="0.45"
          fill="var(--bg-surface)"
        />
        <text
          x="512"
          y="74"
          fill="var(--text-primary)"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Ed25519
        </text>
        <text
          x="512"
          y="89"
          fill="#F59E0B"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          SHA-256 Chain
        </text>

        {/* Bottom Lane strip inside Recourse */}
        <rect
          x="274"
          y="110"
          width="78"
          height="34"
          rx="4"
          stroke="#71717A"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="286"
          y="131"
          fill="#71717A"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L0 READ
        </text>

        <rect
          x="360"
          y="110"
          width="82"
          height="34"
          rx="4"
          stroke="#10B981"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="370"
          y="131"
          fill="#10B981"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L1 WRITE
        </text>

        <rect
          x="450"
          y="110"
          width="82"
          height="34"
          rx="4"
          stroke="#F59E0B"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="460"
          y="131"
          fill="#F59E0B"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L2 STAGE
        </text>

        <rect
          x="540"
          y="110"
          width="66"
          height="34"
          rx="4"
          stroke="#EF4444"
          strokeOpacity="0.45"
          fill="var(--bg-canvas)"
        />
        <text
          x="548"
          y="131"
          fill="#EF4444"
          fontSize="11"
          fontFamily="var(--font-geist-mono), monospace"
        >
          L3 CAP
        </text>

        {/* Connector 2 */}
        <line
          x1="624"
          y1="90"
          x2="686"
          y2="90"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.25"
        />
        <polygon points="686,86 694,90 686,94" fill="currentColor" fillOpacity="0.5" />
        <text
          x="630"
          y="80"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-geist-mono), monospace"
        >
          IDEMPOTENT
        </text>

        {/* Right Node: Upstreams */}
        <rect
          x="696"
          y="24"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="712"
          y="48"
          fill="var(--text-primary)"
          fontSize="12"
          fontFamily="var(--font-geist-mono), monospace"
        >
          PostgreSQL / SQL
        </text>

        <rect
          x="696"
          y="70"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="712"
          y="94"
          fill="var(--text-primary)"
          fontSize="12"
          fontFamily="var(--font-geist-mono), monospace"
        >
          MCP Servers / CRM
        </text>

        <rect
          x="696"
          y="116"
          width="172"
          height="40"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.22"
          fill="var(--bg-canvas)"
        />
        <text
          x="712"
          y="140"
          fill="var(--text-primary)"
          fontSize="12"
          fontFamily="var(--font-geist-mono), monospace"
        >
          Stripe / Payments
        </text>
      </svg>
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
        values: { tier: "enterprise", plan_cents: 19900 },
      },
      before_snapshot_json: { row: { tier: "pro", plan_cents: 4900 } },
      after_result_json: { row: { tier: "enterprise", plan_cents: 19900 } },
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
    <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5">
        <div>
          <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--text-primary)]">
            Interactive Cryptographic Tamper Test
          </span>
          <span className="ml-2 font-mono text-[11px] text-[var(--text-muted)]">
            Edit 1 character below to break the Ed25519 + SHA-256 chain
          </span>
        </div>

        <div className="flex items-center gap-2">
          {report && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 font-mono text-[11px] font-medium ${
                report.valid
                  ? "border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]"
                  : "border-[#EF4444]/40 bg-[#EF4444]/12 text-[#EF4444]"
              }`}
            >
              {report.valid ? (
                <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {report.valid
                ? `VERIFIED (${report.checked_count}/2 RECEIPTS)`
                : "HASH CHAIN BROKEN"}
            </span>
          )}
          <button
            type="button"
            onClick={() => void initSample()}
            className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
            Reset
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12">
        <div className="border-b border-[var(--border-hairline)] p-4 lg:col-span-6 lg:border-r lg:border-b-0">
          <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Transaction #1 Request JSON (Editable)
          </div>
          <textarea
            value={editableText}
            onChange={(e) => void handleEdit(e.target.value)}
            spellCheck={false}
            rows={9}
            className="w-full rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--focus-ring)] focus:outline-none"
          />
        </div>

        <div className="flex flex-col justify-between bg-[var(--bg-canvas)] p-4 lg:col-span-6">
          <div className="space-y-2.5 font-mono text-[11px]">
            <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              Live Browser WebCrypto Verification Report
            </div>
            <div
              className={`rounded-[4px] border p-3 ${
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
              <div className="space-y-1.5 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[10px] text-[var(--text-secondary)]">
                <div className="truncate">
                  <span className="text-[var(--text-muted)]">receipt_1.payload_hash: </span>
                  {receipts[0].payload_hash}
                </div>
                <div className="truncate">
                  <span className="text-[var(--text-muted)]">receipt_1.sig_ed25519:  </span>
                  {receipts[0].signature_ed25519}
                </div>
                <div className="truncate">
                  <span className="text-[var(--text-muted)]">receipt_2.prev_hash:    </span>
                  {receipts[1]?.prev_hash}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
