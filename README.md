# Recourse — ACID Transactions for Autonomous Agents

Recourse is an open-core **Transactional Action & Rollback Proxy** for AI agents. It sits between tool-calling clients (Claude Code, Cursor, LangGraph, custom MCP clients) and real-world MCP servers, REST APIs, and SQL databases, enforcing deterministic execution guarantees across four lanes:
> **Live Interactive Sandbox:** [recourse-proxy.vercel.app](https://recourse-proxy.vercel.app) *(runs in browser Sandbox Mode — zero install required)*

https://github.com/user-attachments/assets/8a26c4df-c20e-4d3c-a72b-f99012016d65

| Lane | Name | Behavior |
| :--- | :--- | :--- |
| `L0` | **Read** | Pass-through read that captures a canonical `SHA-256` ETag in `read_snapshots` for optimistic concurrency validation. |
| `L1` | **Reversible Write** | Writes `PENDING` to SQLite WAL first, verifies read freshness (`ConcurrencyGuard`), snapshots before-state, executes with an idempotency key, and pushes the paired undo action onto a LIFO rollback stack. |
| `L2` | **Staged Irreversible** | Halts execution before upstream side effects (emitting MCP `2026-07-28` `resultType: "input_required"`) until an operator approves or rejects. |
| `L3` | **Blocked / Cap** | Deterministically rejects destructive tools (`drop_table`), unknown tools (fail-closed), and blast-radius overruns (`max_writes_per_run`, `max_spend_cents_per_run`, `max_identical_calls`). |

Every transaction is journaled to **SQLite WAL** (`PENDING` before upstream execution) and sealed with a hash-chained (`SHA-256`) and signed (`Ed25519`) cryptographic receipt. Before executing any LIFO rollback step, Recourse checks live ETag state against `after_etag` and halts cleanly with `CONFLICT` if a human modified the record externally.

---

## Repository Structure

```text
recourse/
├── BLUEPRINT.md                  # Canonical architecture, schema & protocol spec
├── recourse.toml                 # Example policy & declarative compensator manifest
├── crates/
│   ├── recourse-core/            # Policy parser, L0-L3 classifier, Ed25519 receipt chain, ConcurrencyGuard
│   ├── recourse-store/           # SQLite WAL journal (sqlx), migrations, runs/tx/staging/receipts queries
│   ├── recourse-compensator/     # LIFO rollback engine, SQL snapshot planner, L2 staging executor
│   └── recourse-proxy/           # `recourse` binary: MCP HTTP/stdio proxy, Admin REST/SSE & Demo Upstream
├── apps/
│   └── web/                      # Next.js 16.5 Landing Sandbox & 3-pane Control Plane (`/app`)
└── scripts/
    └── demo-agent.ts             # End-to-end chaos script across standard, conflict, and race scenarios
```

---

## 60-Second Quickstart

### 1. Start the Recourse Proxy + Stateful Demo Upstream

```bash
cargo run -p recourse-proxy -- proxy --config recourse.toml --port 4310 --with-demo-upstream
```

This starts:
- **MCP Endpoint (`2026-07-28` & `2025-11-25`):** `POST http://127.0.0.1:4310/mcp`
- **Admin REST & SSE:** `http://127.0.0.1:4310/api/v1/*` (`/runs`, `/staging`, `/events`, `/demo/trigger`)
- **Stateful SQLite Demo Upstream:** `customers`, `tickets`, and `stripe_refunds` at `/demo-upstream/{postgres,tickets,stripe}`

### 2. Launch the Control Plane

```bash
cd apps/web
npm install
npm run dev
```

Open `http://localhost:3000` for the interactive sandbox or `http://localhost:3000/app` for the live 3-pane Control Plane (automatically connects to `http://127.0.0.1:4310` with real-time SSE, or falls back to browser WebCrypto `SANDBOX MODE`).

### 3. Run the Terminal Chaos Script

With `recourse proxy --with-demo-upstream` running on port `4310`:

```bash
RECOURSE_PROXY_URL=http://127.0.0.1:4310 node --experimental-strip-types scripts/demo-agent.ts
```

---

## `recourse.toml` Manifest Reference

```toml
version = 1

[proxy]
listen_addr = "127.0.0.1:4310"
database_url = "sqlite://recourse.db?mode=rwc"
signing_key_env = "RECOURSE_SIGNING_KEY" # 64-char hex Ed25519 seed (ephemeral if unset)

[blast_radius]
max_writes_per_run = 10
max_spend_cents_per_run = 50000 # $500.00 cap per run
max_identical_calls = 3

[upstreams.postgres]
transport = "http"
endpoint = "http://127.0.0.1:4310/demo-upstream/postgres"
auth_header_env = "POSTGRES_MCP_TOKEN" # Never logged in WAL, receipts, or stdout

[[rules]]
tool = "update_row"
upstream = "postgres"
lane = "L1"
resource_key_template = "postgres:{table}:{id}"
require_fresh_read = true

[[compensators]]
tool = "update_row"
snapshot_tool = "select_rows"
undo_tool = "update_row"
[compensators.snapshot_param_map]
table = "$.request.table"
id = "$.request.id"
[compensators.param_map]
table = "$.request.table"
id = "$.request.id"
values = "$.before.row"
```

---

## MCP Client Configuration (Claude Code / Cursor)

### Option A: `stdio` Transport (MCP `2025-11-25`)

```json
{
  "mcpServers": {
    "recourse": {
      "command": "recourse",
      "args": ["proxy", "--config", "/path/to/recourse.toml", "--stdio"]
    }
  }
}
```

### Option B: Streamable HTTP Transport (MCP `2026-07-28`)

```json
{
  "mcpServers": {
    "recourse": {
      "type": "http",
      "url": "http://127.0.0.1:4310/mcp"
    }
  }
}
```

---

## CLI Reference

```bash
recourse proxy --config recourse.toml --port 4310 --with-demo-upstream
recourse runs --config recourse.toml
recourse verify <run_id> --config recourse.toml
recourse rollback <run_id> --config recourse.toml [--force]
recourse stage list --config recourse.toml
recourse stage approve <tx_id> --config recourse.toml
recourse stage reject <tx_id> --reason "Unauthorized refund" --config recourse.toml
```

---

## License

Apache-2.0
