import type { Receipt, TransactionRecord, VerificationReport } from "./types";

export const GENESIS_HASH =
  "0000000000000000000000000000000000000000000000000000000000000000";

export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v !== undefined) {
        sorted[key] = canonicalizeJson(v);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalizeJson(value));
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) {
    throw new Error("Invalid hex length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) {
      throw new Error("Invalid hex character");
    }
    out[i] = byte;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return bytesToHex(new Uint8Array(digest));
}

export async function canonicalSha256Hex(value: unknown): Promise<string> {
  return sha256Hex(canonicalJsonString(value));
}

export async function computeTransactionPayloadHash(
  tx: TransactionRecord
): Promise<string> {
  const payload = {
    tx_id: tx.id,
    run_id: tx.run_id,
    seq_no: tx.seq_no,
    idempotency_key: tx.idempotency_key,
    tool_name: tx.tool_name,
    lane: tx.lane,
    status: tx.status,
    request_json: tx.request_json,
    before_snapshot_json: tx.before_snapshot_json,
    after_result_json: tx.after_result_json,
    resource_key: tx.resource_key,
    resource_etag: tx.resource_etag,
    compensator_json: tx.compensator_json,
  };
  return canonicalSha256Hex(payload);
}

export function buildSigningMessage(receipt: Receipt): string {
  return `recourse-v1:${receipt.run_id}:${receipt.tx_id}:${receipt.seq_no}:${receipt.policy_hash}:${receipt.prev_hash}:${receipt.payload_hash}`;
}

export async function computeReceiptChainHash(
  receipt: Receipt
): Promise<string> {
  return sha256Hex(buildSigningMessage(receipt));
}

export async function verifySingleEd25519Receipt(
  receipt: Receipt
): Promise<{ valid: boolean; reason?: string }> {
  try {
    const pkBytes = hexToBytes(receipt.public_key);
    const sigBytes = hexToBytes(receipt.signature_ed25519);
    if (pkBytes.length !== 32) {
      return { valid: false, reason: `Invalid public key length (${pkBytes.length})` };
    }
    if (sigBytes.length !== 64) {
      return { valid: false, reason: `Invalid signature length (${sigBytes.length})` };
    }

    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(pkBytes),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const msgBytes = new TextEncoder().encode(buildSigningMessage(receipt));
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      toArrayBuffer(sigBytes),
      toArrayBuffer(msgBytes)
    );
    return ok
      ? { valid: true }
      : {
          valid: false,
          reason: `Ed25519 signature verification failed at seq ${receipt.seq_no}`,
        };
  } catch (err) {
    return {
      valid: false,
      reason:
        err instanceof Error
          ? err.message
          : "WebCrypto Ed25519 verification unavailable",
    };
  }
}

export interface BrowserReceiptCheck {
  receipt_id: string;
  seq_no: number;
  prev_hash_ok: boolean;
  payload_hash_ok: boolean;
  signature_ok: boolean;
  reason: string | null;
}

export interface BrowserVerificationResult {
  report: VerificationReport;
  checks: BrowserReceiptCheck[];
}

export async function verifyReceiptChainInBrowser(
  receipts: Receipt[],
  transactions: TransactionRecord[]
): Promise<BrowserVerificationResult> {
  if (receipts.length === 0) {
    return {
      report: {
        valid: true,
        checked_count: 0,
        broken_at_seq: null,
        failure_reason: null,
        head_hash: null,
      },
      checks: [],
    };
  }

  const latestSeqByTx = new Map<string, number>();
  for (const r of receipts) {
    latestSeqByTx.set(r.tx_id, r.seq_no);
  }
  const txById = new Map(transactions.map((t) => [t.id, t]));

  let expectedPrev = GENESIS_HASH;
  let headHash: string | null = null;
  let lastSeq: number | null = null;
  const checks: BrowserReceiptCheck[] = [];

  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    const seqOk = lastSeq === null || r.seq_no > lastSeq;
    lastSeq = r.seq_no;

    const prevOk = seqOk && r.prev_hash === expectedPrev;
    let payloadOk = true;

    if (latestSeqByTx.get(r.tx_id) === r.seq_no) {
      const tx = txById.get(r.tx_id);
      if (tx) {
        const recomputed = await computeTransactionPayloadHash(tx);
        payloadOk = recomputed === r.payload_hash;
      }
    }

    const sigRes = await verifySingleEd25519Receipt(r);
    const sigOk = sigRes.valid;

    let reason: string | null = null;
    if (!seqOk) {
      reason = `Non-monotonic seq_no ${r.seq_no}`;
    } else if (!prevOk) {
      reason = `prev_hash mismatch at seq ${r.seq_no}`;
    } else if (!payloadOk) {
      reason = `payload_hash mismatch at seq ${r.seq_no}: transaction mutated`;
    } else if (!sigOk) {
      reason = sigRes.reason ?? `Signature mismatch at seq ${r.seq_no}`;
    }

    checks.push({
      receipt_id: r.id,
      seq_no: r.seq_no,
      prev_hash_ok: prevOk,
      payload_hash_ok: payloadOk,
      signature_ok: sigOk,
      reason,
    });

    if (reason) {
      return {
        report: {
          valid: false,
          checked_count: i,
          broken_at_seq: r.seq_no,
          failure_reason: reason,
          head_hash: headHash,
        },
        checks,
      };
    }

    headHash = await computeReceiptChainHash(r);
    expectedPrev = headHash;
  }

  return {
    report: {
      valid: true,
      checked_count: receipts.length,
      broken_at_seq: null,
      failure_reason: null,
      head_hash: headHash,
    },
    checks,
  };
}

/**
 * Generates an ephemeral Ed25519 WebCrypto keypair for deterministic client-side Sandbox Mode
 * so browser verification runs authentic Ed25519 cryptography even without a live Rust proxy.
 */
export async function createWebCryptoSigner() {
  const kp = (await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const rawPk = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const publicKeyHex = bytesToHex(rawPk);

  return {
    publicKeyHex,
    async signTransaction(
      tx: TransactionRecord,
      receiptSeqNo: number,
      policyHash: string,
      prevHash: string
    ): Promise<Receipt> {
      const payloadHash = await computeTransactionPayloadHash(tx);
      const receipt: Receipt = {
        id: `rcpt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
        tx_id: tx.id,
        run_id: tx.run_id,
        seq_no: receiptSeqNo,
        policy_hash: policyHash,
        prev_hash: prevHash,
        payload_hash: payloadHash,
        signature_ed25519: "",
        public_key: publicKeyHex,
        created_at: new Date().toISOString(),
      };
      const msg = new TextEncoder().encode(buildSigningMessage(receipt));
      const sigBuf = await crypto.subtle.sign(
        { name: "Ed25519" },
        kp.privateKey,
        toArrayBuffer(msg)
      );
      receipt.signature_ed25519 = bytesToHex(new Uint8Array(sigBuf));
      return receipt;
    },
  };
}
