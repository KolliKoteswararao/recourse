"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Moon, Sun, Terminal } from "lucide-react";
import { DEFAULT_RECOURSE_TOML } from "@/lib/sandbox-engine";
import { CodeBlock } from "./CodeBlock";
import { HeroSimulator } from "./HeroSimulator";
import { ArchitectureDiagram, TamperTest } from "./ProtocolAndTamperTest";
import { RecourseLogo } from "./RecourseLogo";
import { LaneBadge } from "./StatusPill";

const GITHUB_URL =
  process.env.NEXT_PUBLIC_GITHUB_URL ??
  "https://github.com/KolliKoteswararao/recourse";

const INSTALL_CMD =
  "cargo install --git https://github.com/KolliKoteswararao/recourse recourse-proxy";

function InlineCopyButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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

const LANES = [
  {
    lane: "L0" as const,
    name: "READ",
    behavior: "Zero-friction pass-through",
    guarantee:
      "Captures canonical SHA-256 ETag in read_snapshots for multi-second optimistic concurrency checks before subsequent writes.",
  },
  {
    lane: "L1" as const,
    name: "REVERSIBLE WRITE",
    behavior: "Before-snapshot + LIFO undo stack",
    guarantee:
      "Writes PENDING to SQLite WAL first, verifies read snapshot freshness, executes with deterministic idempotency key, and pushes paired undo spec.",
  },
  {
    lane: "L2" as const,
    name: "STAGED IRREVERSIBLE",
    behavior: "MCP 2026-07-28 input_required",
    guarantee:
      "Halts execution before side effects (Stripe refunds, emails, deletes) until a human explicitly approves or rejects via Control Plane or CLI.",
  },
  {
    lane: "L3" as const,
    name: "BLOCKED / BLAST-RADIUS CAP",
    behavior: "Deterministic JSON-RPC rejection",
    guarantee:
      "Blocks destructive DDL (drop_table), unknown tools, or cumulative write/spend/identical-call cap overruns so agents safely re-plan.",
  },
];

export function LandingView() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [copiedInstall, setCopiedInstall] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.add("light");
    } else {
      root.classList.remove("light");
    }
  }, [theme]);

  const copyInstall = () => {
    navigator.clipboard.writeText(INSTALL_CMD);
    setCopiedInstall(true);
    setTimeout(() => setCopiedInstall(false), 1500);
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Hairline Navbar */}
      <header className="sticky top-0 z-40 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]">
        <div className="mx-auto flex h-12 max-w-[1200px] items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link
              href="/"
              className="flex items-center gap-2 text-[var(--text-primary)]"
            >
              <RecourseLogo className="h-4 w-4" />
              <span className="font-mono text-[13px] font-semibold tracking-tight">
                RECOURSE
              </span>
            </Link>

            <nav className="hidden items-center gap-5 text-[12px] font-medium text-[var(--text-secondary)] md:flex">
              <a
                href="#architecture"
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                Architecture
              </a>
              <Link
                href="/app"
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                Control Plane
              </Link>
              <a
                href="#pricing"
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                Pricing
              </a>
              <a
                href="#cli"
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                CLI
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                GitHub
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title="Toggle Paper Light / Obsidian Dark"
              className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {theme === "dark" ? (
                <Sun className="h-3.5 w-3.5" strokeWidth={1.5} />
              ) : (
                <Moon className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
            </button>

            <Link
              href="/app"
              className="inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              Open Console
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] px-4 sm:px-6">
        {/* Hero Section */}
        <section className="border-b border-[var(--border-hairline)] py-14 sm:py-20">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              MCP 2026-07-28 &amp; 2025-11-25 · RECOURSE.LOCK · SQLITE WAL · ED25519
            </div>

            <h1 className="mt-5 text-4xl font-semibold leading-[1.08] tracking-[-0.03em] text-[#F4F4F5] md:text-5xl [.light_&]:text-[#09090B]">
              ACID transactions for autonomous agents.
            </h1>
            <p className="mt-4 max-w-2xl text-lg font-normal leading-relaxed text-[#A1A1AA] md:text-xl [.light_&]:text-[#52525B]">
              Pin MCP tool schemas against rug pulls, stage irreversible writes,
              and roll back hallucinations.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                href="/app"
                className="inline-flex items-center gap-2 rounded-[4px] border border-[var(--focus-ring)] bg-[var(--text-primary)] px-4 py-2 text-[13px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
              >
                Launch Interactive Console
                <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
              </Link>

              <button
                type="button"
                onClick={copyInstall}
                title={INSTALL_CMD}
                className="inline-flex max-w-full min-w-0 items-center gap-2.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 font-mono text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Terminal
                  className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                  strokeWidth={1.5}
                />
                <span className="min-w-0 truncate">{INSTALL_CMD}</span>
                {copiedInstall ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[#10B981]">
                    <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                    Copied
                  </span>
                ) : (
                  <Copy
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    strokeWidth={1.5}
                  />
                )}
              </button>
            </div>
          </div>

          {/* Hero Centerpiece Workbench */}
          <div className="mt-10">
            <HeroSimulator />
          </div>
        </section>

        {/* Architectural Section: The 4 Deterministic Lanes */}
        <section
          id="architecture"
          className="scroll-mt-20 border-b border-[var(--border-hairline)] py-14"
        >
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                Deterministic Policy Enforcement
              </div>
              <h2 className="mt-1.5 text-[24px] font-medium tracking-[-0.03em]">
                Four enforced execution lanes, declared in TOML.
              </h2>
            </div>
            <span className="font-mono text-[12px] text-[var(--text-secondary)]">
              Unknown tools fail closed (L3)
            </span>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Structural Matrix L0-L3 */}
            <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:col-span-6">
              <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5 font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                Lane Classification Matrix
              </div>
              <div className="divide-y divide-[var(--border-hairline)]">
                {LANES.map((item) => (
                  <div key={item.lane} className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <LaneBadge lane={item.lane} />
                        <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                          {item.name}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {item.behavior}
                      </span>
                    </div>
                    <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {item.guarantee}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Syntax-highlighted recourse.toml */}
            <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] lg:col-span-6">
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5 font-mono text-[11px] text-[var(--text-muted)]">
                <span>recourse.toml</span>
                <div className="flex items-center gap-2">
                  <span className="hidden sm:inline">
                    Declarative Policy &amp; Compensators
                  </span>
                  <InlineCopyButton value={DEFAULT_RECOURSE_TOML} />
                </div>
              </div>
              <div className="max-h-[420px] select-text overflow-y-auto p-4 pb-2">
                <CodeBlock code={DEFAULT_RECOURSE_TOML} lang="toml" />
              </div>
            </div>
          </div>
        </section>

        {/* Protocol & Proof Section */}
        <section
          id="protocol"
          className="scroll-mt-20 space-y-6 border-b border-[var(--border-hairline)] py-14"
        >
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              Two-Stage Trust Boundary &amp; Cryptographic Proof
            </div>
            <h2 className="mt-1.5 text-[24px] font-medium tracking-[-0.03em]">
              Pin discovery with recourse.lock, govern execution with Ed25519 WAL receipts.
            </h2>
          </div>

          <ArchitectureDiagram />
          <TamperTest />
        </section>

        {/* Open-Core Pricing Strip */}
        <section
          id="pricing"
          className="scroll-mt-20 border-b border-[var(--border-hairline)] py-14"
        >
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                Open-Core Licensing
              </div>
              <h2 className="mt-1.5 text-[24px] font-medium tracking-[-0.03em]">
                Self-host the Rust core free forever.
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[var(--text-secondary)]">
              No seat minimums · Apache 2.0 proxy engine
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {[
              {
                tier: "Open-Source Core",
                price: "$0",
                unit: "forever",
                summary:
                  "Run Recourse locally or inside CI for MCP stdio and Streamable HTTP.",
                items: [
                  "recourse.lock SHA-256 pinning & L3 stripping",
                  "L0–L3 lane enforcement & SQLite WAL journal",
                  "LIFO rollback with ETag conflict detection",
                  "Ed25519 receipts & browser WebCrypto verify",
                ],
                cta: "Install CLI",
                href: "#cli",
              },
              {
                tier: "Team Cloud",
                price: "$49–$199",
                unit: "/ mo",
                summary:
                  "Shared governance and approval routing for engineering teams shipping agents.",
                items: [
                  "Shared recourse.toml & recourse.lock review queue",
                  "Slack / webhook routing for L2 staged approvals",
                  "Centralized rug-pull alert history & diffing",
                  "90-day retained cryptographic receipt ledger",
                ],
                cta: "Open Console",
                href: "/app",
              },
              {
                tier: "Enterprise VPC",
                price: "Custom",
                unit: "Annual",
                summary:
                  "Dedicated deployment inside your AWS, GCP, or on-premise VPC perimeter.",
                items: [
                  "PostgreSQL HA journal & KMS / HSM Ed25519 keys",
                  "SAML / SSO & granular operator RBAC",
                  "Multi-region proxy fleet & custom compensators",
                  "Immutable SOC 2 / ISO audit log export",
                ],
                cta: "View Repository",
                href: GITHUB_URL,
              },
            ].map((plan) => (
              <div
                key={plan.tier}
                className="flex flex-col justify-between rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                      {plan.tier}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {plan.unit}
                    </span>
                  </div>
                  <div className="mt-3 font-mono text-[26px] font-medium tracking-tight text-[var(--text-primary)] tabular-nums">
                    {plan.price}
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    {plan.summary}
                  </p>
                  <ul className="mt-4 space-y-2 border-t border-[var(--border-hairline)] pt-4 font-mono text-[11px] text-[var(--text-secondary)]">
                    {plan.items.map((line) => (
                      <li key={line} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <a
                  href={plan.href}
                  className="mt-6 inline-flex items-center justify-between rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span>{plan.cta}</span>
                  <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                </a>
              </div>
            ))}
          </div>
        </section>

        {/* CLI Quickstart Section */}
        <section
          id="cli"
          className="scroll-mt-20 border-b border-[var(--border-hairline)] py-12"
        >
          <div className="mb-4 font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            Local Proxy &amp; CLI Commands
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                label: "1. Pin & Verify Schemas",
                cmd: "recourse lock init && recourse lock verify",
              },
              {
                label: "2. Start HTTP + Demo",
                cmd: "recourse proxy --config recourse.toml --with-demo-upstream",
              },
              {
                label: "3. Verify Hash Chain",
                cmd: "recourse verify run_9f3a",
              },
              {
                label: "4. LIFO Rollback",
                cmd: "recourse rollback run_9f3a",
              },
            ].map((item) => (
              <div
                key={item.label}
                className="flex flex-col justify-between rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                    {item.label}
                  </span>
                  <InlineCopyButton value={item.cmd} />
                </div>
                <div className="mt-2 select-text overflow-x-auto whitespace-nowrap rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 pb-2 font-mono text-[11px] text-[var(--text-primary)]">
                  {item.cmd}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* Minimalist Footer */}
      <footer className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 py-8 font-mono text-[11px] text-[var(--text-muted)] sm:px-6">
        <span>Apache 2.0 Core · Self-Host in VPC · MCP 2026-07-28 Native</span>
        <Link
          href="/app"
          className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          Open Control Plane
          <ArrowRight className="h-3 w-3" strokeWidth={1.5} />
        </Link>
      </footer>
    </div>
  );
}
