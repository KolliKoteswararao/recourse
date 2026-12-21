"use client";

import React, { useState } from "react";
import { Check, Copy, Plug, X } from "lucide-react";
import { PROXY_BASE_URL } from "@/lib/api";
import { CodeBlock } from "./CodeBlock";

interface ConnectAgentModalProps {
  open: boolean;
  onClose: () => void;
}

function SnippetCard({
  title,
  subtitle,
  code,
  lang,
}: {
  title: string;
  subtitle: string;
  code: string;
  lang: "json" | "toml" | "sql";
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="overflow-hidden rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
        <div>
          <div className="text-[12px] font-medium text-[var(--text-primary)]">
            {title}
          </div>
          <div className="font-mono text-[10px] text-[var(--text-muted)]">
            {subtitle}
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#10B981]" strokeWidth={1.5} />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" strokeWidth={1.5} />
              Copy
            </>
          )}
        </button>
      </div>
      <div className="p-3">
        <CodeBlock code={code} lang={lang} />
      </div>
    </div>
  );
}

export function ConnectAgentModal({ open, onClose }: ConnectAgentModalProps) {
  if (!open) return null;

  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        recourse: {
          command: "recourse",
          args: ["proxy", "--config", "/path/to/recourse.toml", "--stdio"],
        },
      },
    },
    null,
    2
  );

  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        recourse: {
          type: "http",
          url: `${PROXY_BASE_URL}/mcp`,
          headers: {
            "MCP-Protocol-Version": "2026-07-28",
          },
        },
      },
    },
    null,
    2
  );

  const lockCmd = `# 1. Pin all allowed (non-L3) upstream tool schemas\nrecourse lock init --config recourse.toml\n\n# 2. Verify in CI (exits non-zero on schema drift)\nrecourse lock verify --config recourse.toml`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-[#10B981]" strokeWidth={1.5} />
            <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              Connect Agent to Recourse
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[4px] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4">
          <SnippetCard
            title="a) Claude Code / Cursor (stdio wrapper)"
            subtitle="MCP 2025-11-25 newline-delimited JSON-RPC transport"
            code={stdioConfig}
            lang="json"
          />
          <SnippetCard
            title="b) Production Streamable HTTP MCP client"
            subtitle="MCP 2026-07-28 stateless HTTP + Multi Round-Trip input_required"
            code={httpConfig}
            lang="json"
          />
          <SnippetCard
            title="c) Pin & Verify MCP Tool Schemas (CI)"
            subtitle="Generates recourse.lock with canonical SHA-256 fingerprints"
            code={lockCmd}
            lang="toml"
          />
        </div>
      </div>
    </div>
  );
}
