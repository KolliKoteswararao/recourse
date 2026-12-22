import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { Analytics } from "@vercel/analytics/next";

export const metadata: Metadata = {
  title: "Recourse — ACID Transactions for Autonomous Agents",
  description:
    "Transactional action & rollback proxy for AI agents. Stage, verify with Ed25519 hash chains, and execute LIFO rollbacks before hallucinations touch production.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased selection:bg-zinc-700/40">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
