# Recourse — Transactional Action & Rollback Proxy for AI Agents ("ACID for Agents")

> **Single Source of Truth:** This document defines the architecture, repository layout, protocol specifications, database schema, cryptographic guarantees, security invariants, and design constitution for **Recourse**.

---

## 1. Product Thesis & Core Architecture

Recourse sits between autonomous AI agents (Claude Code, Cursor, LangGraph, custom tool-calling agents) and real-world MCP servers, REST APIs, and PostgreSQL databases. It separates probabilistic reasoning from deterministic execution across four enforced lanes:

| Lane | Name | Execution Behavior | Side-Effect Guarantee |
| :--- | :--- | :--- | :--- |
| **L0** | **READ** | Zero-friction pass-through. | Records canonical resource ETag / content hash in `read_snapshots` for multi-second optimistic concurrency validation. |
| **L1** | **REVERSIBLE WRITE** | Captures before-state via paired snapshot hook, writes `PENDING` to WAL, executes with deterministic idempotency key, pushes exact compensating undo action onto LIFO rollback stack. | Atomic journal + live ETag conflict detection prior to LIFO unwind. |
| **L2** | **STAGED IRREVERSIBLE** | Halts execution before upstream side effects (emitting MCP `2026-07-28` Multi Round-Trip `resultType: "input_required"` + queuing in HTTP staging table). | Zero upstream execution until explicit human `APPROVE` or `REJECT`. |
| **L3** | **BLOCKED / BLAST-RADIUS CAP** | Deterministically rejects destructive tools (`drop_table`), policy violations, or cumulative run caps (`max_writes_per_run`, `max_spend_cents_per_run`, `max_identical_calls`). | Structured JSON-RPC error returned so the agent can safely re-plan. |

Every committed, staged, blocked, unresolved, or rolled-back action writes to a **SQLite WAL** journal first (`PENDING` before upstream execution) and emits a **hash-chained (`SHA-256`) + signed (`Ed25519`) cryptographic receipt**.

---

## 2. Monorepo Structure

```text
recourse/
├── BLUEPRINT.md                  # Canonical architecture & spec
├── Cargo.toml                    # Rust workspace manifest (Edition 2024, MSRV 1.88+)
├── recourse.toml                 # Policy rules, blast-radius caps & declarative compensators
├── crates/
│   ├── recourse-core/            # Policy parser, lane classifier, Ed25519 receipt chain, SHA-256 canonical hashing, concurrency guard
│   ├── recourse-store/           # SQLite WAL journal (sqlx), migrations, runs/tx/staging/receipt/snapshot queries
│   ├── recourse-compensator/     # LIFO rollback engine, SQL row-snapshot undo, declarative MCP undo, L2 staging executor
│   └── recourse-proxy/           # Binary CLI (`recourse`): stdio + Streamable HTTP MCP proxy, Admin REST/SSE API + Demo Upstream
├── apps/
│   └── web/                      # Next.js 16.5 (App Router, TypeScript strict, Tailwind v4) — Landing + Live Sandbox + Control Plane
└── scripts/
    └── demo-agent.ts             # Multi-scenario chaos script exercising Postgres + Tickets + Stripe
```

---

## 3. Tech Stack & Protocol Compatibility

- **Backend / Proxy:** Rust (Edition 2024, MSRV 1.88+), `tokio`, `axum`, `reqwest`, `sqlx` (SQLite WAL mode), `ed25519-dalek`, `sha2`, `serde`, `serde_json`, `toml`, `clap`, `tower-http`, `tracing`, `uuid`, `chrono`, `hex`.
- **MCP Protocol:** Wire-faithful JSON-RPC 2.0 proxy supporting:
  - **MCP `2026-07-28`**: Stateless Streamable HTTP, `Mcp-Method` / `Mcp-Name` headers, Multi Round-Trip Requests (`resultType: "input_required"`).
  - **MCP `2025-11-25`**: Backward-compatible `stdio` and Streamable HTTP transports.
- **Frontend:** Next.js 16.5 (React 19, TypeScript strict), Tailwind CSS v4, `motion`, `cmdk`, `shiki`, `@xyflow/react`, `lucide-react`, `Geist` + `Geist Mono`.

---

## 4. Database Schema (SQLite WAL — `crates/recourse-store/migrations/`)

1. **`runs`**
   - `id TEXT PRIMARY KEY`
   - `agent_id TEXT NOT NULL`
   - `delegator_id TEXT NOT NULL`
   - `status TEXT NOT NULL` (`ACTIVE | COMMITTED | STAGED | ROLLED_BACK | CONFLICT | FAILED`)
   - `blast_writes_count INTEGER NOT NULL DEFAULT 0`
   - `blast_spend_cents INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`
   - `updated_at TEXT NOT NULL`

2. **`transactions`**
   - `id TEXT PRIMARY KEY`
   - `run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE`
   - `seq_no INTEGER NOT NULL`
   - `idempotency_key TEXT NOT NULL UNIQUE`
   - `tool_name TEXT NOT NULL`
   - `lane TEXT NOT NULL` (`L0 | L1 | L2 | L3`)
   - `status TEXT NOT NULL` (`PENDING | COMMITTED | STAGED | APPROVED | REJECTED | ROLLED_BACK | CONFLICT | UNRESOLVED | BLOCKED`)
   - `request_json TEXT NOT NULL`
   - `before_snapshot_json TEXT`
   - `after_result_json TEXT`
   - `resource_key TEXT`
   - `resource_etag TEXT`
   - `compensator_json TEXT`
   - `latency_ms INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`
   - Unique index on `(run_id, seq_no)`

3. **`receipts`**
   - `id TEXT PRIMARY KEY`
   - `tx_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE`
   - `run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE`
   - `seq_no INTEGER NOT NULL`
   - `policy_hash TEXT NOT NULL`
   - `prev_hash TEXT NOT NULL`
   - `payload_hash TEXT NOT NULL`
   - `signature_ed25519 TEXT NOT NULL`
   - `public_key TEXT NOT NULL`
   - `created_at TEXT NOT NULL`
   - Unique index on `(run_id, seq_no)`

4. **`read_snapshots`**
   - `id TEXT PRIMARY KEY`
   - `run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE`
   - `resource_key TEXT NOT NULL`
   - `etag_hash TEXT NOT NULL`
   - `captured_at TEXT NOT NULL`

### SQLite Connection Pragmas
- `PRAGMA journal_mode = WAL;`
- `PRAGMA synchronous = NORMAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`

---

## 5. Cryptographic Receipt Chain Specification

1. **Canonical JSON Hashing (`SHA-256`):**
   - All JSON objects have keys sorted lexicographically recursively prior to serialization (`canonical_json`).
   - `payload_hash` = lowercase hex `SHA-256` of the canonical JSON payload representing the transaction record (`tx_id`, `run_id`, `seq_no`, `idempotency_key`, `tool_name`, `lane`, `status`, `request_json`, `before_snapshot_json`, `after_result_json`, `resource_key`, `resource_etag`, `compensator_json`).
   - `policy_hash` = lowercase hex `SHA-256` of the canonical JSON representation of the active `recourse.toml` policy configuration.
2. **Hash Chaining:**
   - Genesis `prev_hash` (`seq_no == 1` or first receipt in run) = `"0000000000000000000000000000000000000000000000000000000000000000"` (64 zero hex characters).
   - For subsequent receipts `i > 0`: `receipt[i].prev_hash == receipt[i - 1].chain_hash` (where `chain_hash = SHA-256(prev_hash || ":" || payload_hash || ":" || policy_hash || ":" || seq_no)`), or equivalently `receipt[i].prev_hash == receipt[i - 1].payload_hash`? Wait: chaining via `receipt_hash = SHA-256(signing_message)` binds `prev_hash`, `payload_hash`, `policy_hash`, `tx_id`, `run_id`, `seq_no` into the next `prev_hash`, preventing any splicing or field tampering. Specifically:
     - **Signing Message (UTF-8 bytes):** `recourse-v1:{run_id}:{tx_id}:{seq_no}:{policy_hash}:{prev_hash}:{payload_hash}`
     - **Signature:** `Ed25519` signature over the Signing Message bytes, encoded as lowercase hex (64 bytes -> 128 hex chars).
     - **Linkage:** `receipt[i].prev_hash == SHA-256(signing_message(receipt[i - 1]))` (lowercase hex).
     - Both Rust (`ed25519-dalek`) and Browser WebCrypto (`crypto.subtle.verify("Ed25519", ...)` + `crypto.subtle.digest("SHA-256", ...)`) execute the exact same algorithm independently.

---

## 6. Non-Negotiable Security & Reliability Rules

1. **Zero Secret Leakage:** Never log raw upstream API keys, bearer tokens, or database credentials in WAL, receipts, or stdout/stderr. Secret fields in config use environment variable indirection (`${VAR}`) and are redacted before serialization.
2. **WAL-First Ordering:** `PENDING` transaction rows MUST be committed to SQLite WAL before any upstream network or database call fires.
3. **Timeout Safety:** Upstream network timeouts on L1 or L2 writes MUST transition the transaction to `UNRESOLVED` with reconciliation metadata — never blindly auto-retry non-idempotent writes.
4. **Optimistic Concurrency & Conflict Detection:**
   - L0 reads record `resource_key -> etag_hash` in `read_snapshots`.
   - Before an L1 write executes, `ConcurrencyGuard` checks whether the resource's live ETag still matches the run's recorded `read_snapshot` ETag; stale writes are rejected before mutating state.
   - Before executing a LIFO rollback on any L1 transaction, a live state check compares current ETag vs `resource_etag` (`after_etag`). If modified externally (e.g., human edit), rollback halts cleanly with status `CONFLICT` and exposes the before/current diff unless explicitly overridden (`--force`).
5. **Independent Verification:** `recourse verify <run_id>` in CLI and WebCrypto `Ed25519` verification in the Control Plane both validate the complete payload hash, hash-chain linkage, and signatures from genesis.

---

## 7. Design Constitution (Control Plane & Landing Page)

- **Palette:** Obsidian dark default (`#09090B` canvas, `#0E1013` primary surface, `#14161A` elevated panel, `#1A1D23` hover) with hairline borders (`1px solid rgba(255,255,255,0.075)`), crisp Paper Light toggle, and surgical semantic accents (`#71717A` L0, `#10B981` L1, `#F59E0B` L2, `#EF4444` L3/Conflict, `#E4E4E7` focus).
- **Typography:** `Geist` + `Geist Mono` (`tabular-nums` for hashes, timestamps, latencies, diffs, and IDs).
- **Strict Anti-AI-Slop Rules:** Zero neon glow gradients, zero generic 3-column bento icon cards, zero fake KPI counters, zero heavy glassmorphism, crisp `4px`/`6px` architectural radii, and functional mechanical transitions (`duration: 0.16`, `ease: [0.2, 0, 0, 1]`).
