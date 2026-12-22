"use client";

import React, { useEffect, useState } from "react";
import { codeToHtml } from "shiki";

interface CodeBlockProps {
  code: string;
  lang?: "json" | "toml" | "sql";
  className?: string;
}

export function CodeBlock({ code, lang = "json", className = "" }: CodeBlockProps) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    codeToHtml(code, {
      lang,
      themes: {
        dark: "github-dark-default",
        light: "github-light-default",
      },
      defaultColor: false,
    })
      .then((out) => {
        if (active) setHtml(out);
      })
      .catch(() => {
        if (active) setHtml(null);
      });
    return () => {
      active = false;
    };
  }, [code, lang]);

  if (!html) {
    return (
      <pre
        className={`w-full min-w-0 max-w-full select-text overflow-x-auto pb-2 font-mono text-[12px] leading-relaxed text-[var(--text-secondary)] ${className}`}
      >
        <code>{code}</code>
      </pre>
    );
  }

  return (
    <div
      className={`w-full min-w-0 max-w-full select-text overflow-x-auto pb-2 font-mono text-[12px] ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
