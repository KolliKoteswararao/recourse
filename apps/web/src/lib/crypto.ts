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

/**
 * Pure-JS SHA-256 fallback used only when `window.crypto.subtle` is unavailable
 * (e.g. plain HTTP non-localhost origins).
 */
function sha256FallbackHex(inputBytes: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const rrot = (v: number, n: number) => (v >>> n) | (v << (32 - n));
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = inputBytes.length * 8;
  const paddedLen = Math.ceil((inputBytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(inputBytes);
  buf[inputBytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rrot(w[i - 15], 7) ^ rrot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rrot(w[i - 2], 17) ^ rrot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, "0"))
    .join("");
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      toArrayBuffer(bytes)
    );
    return bytesToHex(new Uint8Array(digest));
  }
  return sha256FallbackHex(bytes);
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
    if (receipt.public_key.startsWith("sandbox_")) {
      const expected = await sha256Hex(
        `sig:${receipt.public_key}:${buildSigningMessage(receipt)}`
      );
      const ok = receipt.signature_ed25519 === `${expected}${expected}`;
      return ok
        ? { valid: true }
        : {
            valid: false,
            reason: `Sandbox signature mismatch at seq ${receipt.seq_no}`,
          };
    }

    if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
      return {
        valid: false,
        reason:
          "WebCrypto Ed25519 requires HTTPS or localhost; SHA-256 chain check completed.",
      };
    }

    const pkBytes = hexToBytes(receipt.public_key);
    const sigBytes = hexToBytes(receipt.signature_ed25519);
    if (pkBytes.length !== 32) {
      return { valid: false, reason: `Invalid public key length (${pkBytes.length})` };
    }
    if (sigBytes.length !== 64) {
      return { valid: false, reason: `Invalid signature length (${sigBytes.length})` };
    }

    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toArrayBuffer(pkBytes),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const msgBytes = new TextEncoder().encode(buildSigningMessage(receipt));
    const ok = await globalThis.crypto.subtle.verify(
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

function randomId12(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  }
  return Math.random().toString(16).slice(2, 14).padEnd(12, "0");
}

/**
 * Generates an ephemeral Ed25519 WebCrypto keypair for deterministic client-side Sandbox Mode.
 * Falls back cleanly to deterministic SHA-256 signing when Ed25519 WebCrypto is unavailable
 * (e.g. non-HTTPS origins).
 */
export async function createWebCryptoSigner() {
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    try {
      const kp = (await globalThis.crypto.subtle.generateKey(
        { name: "Ed25519" },
        true,
        ["sign", "verify"]
      )) as CryptoKeyPair;
      const rawPk = new Uint8Array(
        await globalThis.crypto.subtle.exportKey("raw", kp.publicKey)
      );
      const publicKeyHex = bytesToHex(rawPk);

      return {
        publicKeyHex,
        algorithm: "ed25519" as const,
        async signTransaction(
          tx: TransactionRecord,
          receiptSeqNo: number,
          policyHash: string,
          prevHash: string
        ): Promise<Receipt> {
          const payloadHash = await computeTransactionPayloadHash(tx);
          const receipt: Receipt = {
            id: `rcpt_${randomId12()}`,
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
          const sigBuf = await globalThis.crypto.subtle.sign(
            { name: "Ed25519" },
            kp.privateKey,
            toArrayBuffer(msg)
          );
          receipt.signature_ed25519 = bytesToHex(new Uint8Array(sigBuf));
          return receipt;
        },
      };
    } catch {
      // Fall through to deterministic SHA-256 sandbox signer below
    }
  }

  const fallbackPk = `sandbox_${randomId12()}${randomId12()}`;
  return {
    publicKeyHex: fallbackPk,
    algorithm: "sha256-fallback" as const,
    async signTransaction(
      tx: TransactionRecord,
      receiptSeqNo: number,
      policyHash: string,
      prevHash: string
    ): Promise<Receipt> {
      const payloadHash = await computeTransactionPayloadHash(tx);
      const receipt: Receipt = {
        id: `rcpt_${randomId12()}`,
        tx_id: tx.id,
        run_id: tx.run_id,
        seq_no: receiptSeqNo,
        policy_hash: policyHash,
        prev_hash: prevHash,
        payload_hash: payloadHash,
        signature_ed25519: "",
        public_key: fallbackPk,
        created_at: new Date().toISOString(),
      };
      const digest = await sha256Hex(
        `sig:${fallbackPk}:${buildSigningMessage(receipt)}`
      );
      receipt.signature_ed25519 = `${digest}${digest}`;
      return receipt;
    },
  };
}
