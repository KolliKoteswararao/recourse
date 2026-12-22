import type { NextConfig } from "next";

const extraConnectOrigins = [
  process.env.NEXT_PUBLIC_RECOURSE_API_URL,
  process.env.NEXT_PUBLIC_RECOURSE_PROXY_URL,
]
  .filter((v): v is string => Boolean(v && v.trim()))
  .map((v) => {
    try {
      return new URL(v).origin;
    } catch {
      return null;
    }
  })
  .filter((v): v is string => v !== null);

const connectSrc = Array.from(
  new Set([
    "'self'",
    "http://127.0.0.1:4310",
    "http://localhost:4310",
    ...extraConnectOrigins,
  ])
).join(" ");

const isDev = process.env.NODE_ENV !== "production";

const scriptSrc = [
  "'self'",
  "'unsafe-inline'",
  "'wasm-unsafe-eval'",
  ...(isDev ? ["'unsafe-eval'"] : []),
].join(" ");

const cspHeader = [
  "default-src 'self'",
  `script-src ${scriptSrc}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src ${connectSrc}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "Content-Security-Policy", value: cspHeader },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
