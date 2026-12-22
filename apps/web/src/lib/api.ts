import type {
  DemoScenario,
  DemoStateSnapshot,
  LockfileOverview,
  PolicySummary,
  RollbackReport,
  RunDetail,
  RunRecord,
  SchemaAlertRecord,
  TransactionRecord,
  VerificationReport,
} from "./types";

export const PROXY_BASE_URL =
  process.env.NEXT_PUBLIC_RECOURSE_PROXY_URL ?? "http://127.0.0.1:4310";

async function fetchJson<T>(
  path: string,
  init?: RequestInit
): Promise<{ data: T; latencyMs: number }> {
  const t0 = performance.now();
  const res = await fetch(`${PROXY_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const latencyMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  const data = (await res.json()) as T;
  return { data, latencyMs };
}

export async function checkProxyHealth() {
  return fetchJson<{
    status: string;
    service: string;
    version: string;
    policy_hash: string;
    public_key: string;
    demo_upstream_enabled: boolean;
  }>("/api/v1/health");
}

export async function fetchPolicy() {
  return fetchJson<PolicySummary>("/api/v1/policy");
}

export async function fetchRuns() {
  return fetchJson<{ runs: RunRecord[] }>("/api/v1/runs");
}

export async function fetchRunDetail(runId: string) {
  return fetchJson<RunDetail>(`/api/v1/runs/${encodeURIComponent(runId)}`);
}

export async function verifyRunOnProxy(runId: string) {
  return fetchJson<VerificationReport>(
    `/api/v1/runs/${encodeURIComponent(runId)}/verify`
  );
}

export async function fetchStagingQueue() {
  return fetchJson<{ staged: TransactionRecord[] }>("/api/v1/staging");
}

export async function approveStagedOnProxy(txId: string) {
  return fetchJson<{ transaction: TransactionRecord; run_status: string }>(
    `/api/v1/staging/${encodeURIComponent(txId)}/approve`,
    { method: "POST", body: "{}" }
  );
}

export async function rejectStagedOnProxy(txId: string, reason?: string) {
  return fetchJson<{ transaction: TransactionRecord; run_status: string }>(
    `/api/v1/staging/${encodeURIComponent(txId)}/reject`,
    {
      method: "POST",
      body: JSON.stringify({ reason: reason ?? "Rejected via Control Plane" }),
    }
  );
}

export async function rollbackRunOnProxy(runId: string, force = false) {
  return fetchJson<RollbackReport>(
    `/api/v1/runs/${encodeURIComponent(runId)}/rollback`,
    {
      method: "POST",
      body: JSON.stringify({ force }),
    }
  );
}

export async function triggerDemoOnProxy(scenario: DemoScenario) {
  return fetchJson<{
    scenario: DemoScenario;
    run_id: string;
    rollback: RollbackReport | null;
  }>("/api/v1/demo/trigger", {
    method: "POST",
    body: JSON.stringify({ scenario }),
  });
}

export async function resetDemoOnProxy(clearRuns = false) {
  return fetchJson<{ reset: boolean; cleared_runs: boolean }>(
    "/api/v1/demo/reset",
    {
      method: "POST",
      body: JSON.stringify({ clear_runs: clearRuns }),
    }
  );
}

export async function fetchDemoState() {
  return fetchJson<DemoStateSnapshot>("/api/v1/demo/state");
}

export async function fetchLockfile() {
  return fetchJson<LockfileOverview>("/api/v1/lockfile");
}

export async function approveSchemaAlertOnProxy(
  alertId: string,
  approvedBy = "control-plane-operator"
) {
  return fetchJson<{ alert: SchemaAlertRecord }>(
    `/api/v1/lockfile/approve/${encodeURIComponent(alertId)}`,
    {
      method: "POST",
      body: JSON.stringify({ approved_by: approvedBy }),
    }
  );
}

export async function resetLockfileOnProxy() {
  return fetchJson<{ reset: boolean; dismissed_alerts: number }>(
    "/api/v1/lockfile/reset",
    { method: "POST", body: "{}" }
  );
}

export async function verifyLockfileOnProxy() {
  return fetchJson<{
    valid: boolean;
    verified_count: number;
    rug_pull_count: number;
    unpinned_count: number;
  }>("/api/v1/lockfile/verify", { method: "POST", body: "{}" });
}

export function subscribeProxyEvents(onEvent: () => void): () => void {
  const es = new EventSource(`${PROXY_BASE_URL}/api/v1/events`);
  const handler = () => onEvent();
  es.addEventListener("run_started", handler);
  es.addEventListener("tx_recorded", handler);
  es.addEventListener("tx_staged", handler);
  es.addEventListener("tx_blocked", handler);
  es.addEventListener("tx_resolved", handler);
  es.addEventListener("rollback_completed", handler);
  es.addEventListener("run_tainted", handler);
  es.addEventListener("schema_alert", handler);
  es.addEventListener("schema_lock_updated", handler);
  return () => {
    es.close();
  };
}
