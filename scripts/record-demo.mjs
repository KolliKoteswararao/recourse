#!/usr/bin/env node
/**
 * Upgraded standalone Playwright demo recorder for Recourse (X launch video, 1280x720).
 * Records with a smooth floating cursor ring, centered framing, green->red tamper flip,
 * interactive /app Control Plane chaos run, and trimmed dark-frame-0 H.264 MP4 export.
 *
 * Usage:
 *   node scripts/record-demo.mjs
 *
 * Optional env vars:
 *   RECOURSE_DEMO_URL   Target URL (default: https://recourse-proxy.vercel.app)
 *   OUTPUT_DIR          Output directory (default: ./demo-recordings)
 *   PLAYWRIGHT_PATH     Explicit path to playwright / playwright-core module
 *   HEADED=1            Show Chromium window while recording
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TARGET_URL = process.env.RECOURSE_DEMO_URL || "https://recourse-proxy.vercel.app";
const OUTPUT_DIR = path.resolve(process.env.OUTPUT_DIR || "./demo-recordings");
const MP4_OUTPUT = path.join(OUTPUT_DIR, "recourse-demo.mp4");
const HEADLESS = process.env.HEADED !== "1";

const CURSOR_INIT_SCRIPT = () => {
  const CURSOR_ID = "__recourse_demo_cursor__";
  const STYLE_ID = "__recourse_demo_cursor_style__";

  const ensureCursor = () => {
    if (!document.head || !document.body) return null;

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = `
        #${CURSOR_ID} {
          position: fixed;
          top: 0;
          left: 0;
          width: 16px;
          height: 16px;
          border-radius: 9999px;
          pointer-events: none;
          z-index: 2147483647;
          transform: translate3d(-100px, -100px, 0) translate(-50%, -50%);
          border: 1.5px solid rgba(255, 255, 255, 0.92);
          background: radial-gradient(circle, rgba(16, 185, 129, 0.85) 0%, rgba(16, 185, 129, 0.25) 55%, rgba(16, 185, 129, 0) 75%);
          box-shadow: 0 0 0 1px rgba(9, 9, 11, 0.45), 0 0 12px rgba(16, 185, 129, 0.45);
          transition: width 120ms ease, height 120ms ease, background 120ms ease;
          will-change: transform;
        }
        #${CURSOR_ID}.is-clicking {
          width: 12px;
          height: 12px;
          border-color: #10B981;
          box-shadow: 0 0 0 6px rgba(16, 185, 129, 0.28), 0 0 18px rgba(16, 185, 129, 0.65);
        }
        .__recourse_click_pulse__ {
          position: fixed;
          width: 16px;
          height: 16px;
          border-radius: 9999px;
          pointer-events: none;
          z-index: 2147483646;
          border: 1.5px solid rgba(16, 185, 129, 0.9);
          transform: translate(-50%, -50%) scale(0.8);
          animation: recourseCursorPulse 420ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        @keyframes recourseCursorPulse {
          0% {
            opacity: 0.9;
            transform: translate(-50%, -50%) scale(0.75);
          }
          100% {
            opacity: 0;
            transform: translate(-50%, -50%) scale(2.6);
          }
        }
      `;
      document.head.appendChild(style);
    }

    let el = document.getElementById(CURSOR_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = CURSOR_ID;
      document.body.appendChild(el);
    }
    return el;
  };

  let lastX = 640;
  let lastY = 360;

  window.addEventListener(
    "mousemove",
    (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      const el = ensureCursor();
      if (el) {
        el.style.transform = `translate3d(${lastX}px, ${lastY}px, 0) translate(-50%, -50%)`;
      }
    },
    { passive: true, capture: true }
  );

  window.addEventListener(
    "mousedown",
    (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      const el = ensureCursor();
      if (el) {
        el.classList.add("is-clicking");
        el.style.transform = `translate3d(${lastX}px, ${lastY}px, 0) translate(-50%, -50%)`;
      }
      if (document.body) {
        const ring = document.createElement("div");
        ring.className = "__recourse_click_pulse__";
        ring.style.left = `${lastX}px`;
        ring.style.top = `${lastY}px`;
        document.body.appendChild(ring);
        setTimeout(() => ring.remove(), 460);
      }
    },
    { passive: true, capture: true }
  );

  window.addEventListener(
    "mouseup",
    () => {
      const el = ensureCursor();
      if (el) el.classList.remove("is-clicking");
    },
    { passive: true, capture: true }
  );

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureCursor, { once: true });
  } else {
    ensureCursor();
  }
};

async function loadPlaywright() {
  const candidates = ["playwright", "playwright-core"];
  if (process.env.PLAYWRIGHT_PATH) {
    candidates.unshift(process.env.PLAYWRIGHT_PATH);
  }

  for (const spec of candidates) {
    try {
      const mod = await import(spec);
      if (mod?.chromium) return mod;
      if (mod?.default?.chromium) return mod.default;
    } catch {
      // Try next candidate.
    }
  }

  try {
    const globalRoot = execFileSync("npm", ["root", "-g"], {
      encoding: "utf8",
      shell: process.platform === "win32",
    }).trim();
    for (const pkg of ["playwright", "playwright-core"]) {
      const entry = path.join(globalRoot, pkg, "index.mjs");
      if (fs.existsSync(entry)) {
        const mod = await import(pathToFileURL(entry).href);
        if (mod?.chromium) return mod;
      }
      const cjsEntry = path.join(globalRoot, pkg, "index.js");
      if (fs.existsSync(cjsEntry)) {
        const mod = await import(pathToFileURL(cjsEntry).href);
        if (mod?.chromium) return mod;
        if (mod?.default?.chromium) return mod.default;
      }
    }
  } catch {
    // Ignore global lookup error.
  }

  throw new Error(
    "Could not load `playwright` or `playwright-core`. Install one (`npm install -g playwright-core`) or set PLAYWRIGHT_PATH."
  );
}

function findPreinstalledChromium() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "ms-playwright")
      : null,
    process.platform === "darwin" && process.env.HOME
      ? path.join(process.env.HOME, "Library", "Caches", "ms-playwright")
      : null,
    process.env.HOME ? path.join(process.env.HOME, ".cache", "ms-playwright") : null,
  ].filter(Boolean);

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root).filter((n) => n.startsWith("chromium-")).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      const candidates = [
        path.join(root, dir, "chrome-win64", "chrome.exe"),
        path.join(root, dir, "chrome-win", "chrome.exe"),
        path.join(root, dir, "chrome-linux", "chrome"),
        path.join(root, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const exe of candidates) {
        if (fs.existsSync(exe)) return exe;
      }
    }
  }
  return undefined;
}

function findFfmpegInDir(rootDir, maxDepth = 4) {
  if (!rootDir || !fs.existsSync(rootDir) || maxDepth < 0) return [];
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findFfmpegInDir(full, maxDepth - 1));
    } else if (entry.name.toLowerCase() === "ffmpeg.exe" || entry.name === "ffmpeg") {
      results.push(full);
    }
  }
  return results;
}

function findH264Ffmpeg() {
  const candidates = [];

  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const resolved = execFileSync(cmd, ["ffmpeg"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    candidates.push(...resolved);
  } catch {
    // Not on PATH yet.
  }

  // Also check Windows WinGet package installs directly in case PATH hasn't refreshed.
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const wingetRoot = path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
    candidates.push(...findFfmpegInDir(wingetRoot, 4));
  }

  for (const bin of candidates) {
    try {
      const encoders = execFileSync(bin, ["-encoders"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (encoders.includes("libx264")) return bin;
    } catch {
      // Skip unusable binary.
    }
  }

  return null;
}

async function pause(page, ms) {
  await page.waitForTimeout(ms);
}

async function smoothScrollTo(page, topY, waitMs = 650) {
  await page.evaluate((y) => {
    window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
  }, topY);
  await pause(page, waitMs);
}

async function scrollElementIntoFrame(page, locator, block = "center", extraOffset = 0) {
  const targetY = await locator.evaluate(
    (el, opts) => {
      const rect = el.getBoundingClientRect();
      const absTop = rect.top + window.scrollY;
      if (opts.block === "start") {
        return absTop + opts.extraOffset;
      }
      if (opts.block === "end") {
        return absTop + rect.height - window.innerHeight + opts.extraOffset;
      }
      return absTop + rect.height / 2 - window.innerHeight / 2 + opts.extraOffset;
    },
    { block, extraOffset }
  );
  await smoothScrollTo(page, targetY, 650);
}

async function moveCursorTo(page, locator, steps = 18) {
  const box = await locator.boundingBox();
  if (!box) return false;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy, { steps });
  return true;
}

async function smoothClick(page, locator, { steps = 18, settleMs = 150, autoScroll = false } = {}) {
  await locator.waitFor({ state: "visible", timeout: 15_000 });
  if (autoScroll) {
    await locator.scrollIntoViewIfNeeded();
    await pause(page, 250);
  }
  const moved = await moveCursorTo(page, locator, steps);
  if (!moved) {
    await locator.click();
    return;
  }
  await pause(page, settleMs);
  await page.mouse.down();
  await pause(page, 95);
  await page.mouse.up();
}

async function waitForDarkPaint(page) {
  await page.waitForFunction(
    () => {
      const bg = getComputedStyle(document.body).backgroundColor;
      return bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(255, 255, 255)";
    },
    { timeout: 10_000 }
  );
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  );
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const { chromium } = await loadPlaywright();

  const launchOptions = { headless: HEADLESS };
  const preinstalled = findPreinstalledChromium();
  try {
    const testLaunch = await chromium.launch({ headless: true });
    await testLaunch.close();
  } catch {
    if (preinstalled) {
      console.log(`Using preinstalled Chromium: ${preinstalled}`);
      launchOptions.executablePath = preinstalled;
    }
  }

  console.log(`Recording X launch demo of ${TARGET_URL} at 1280x720 (deviceScaleFactor: 2)...`);
  const browser = await chromium.launch(launchOptions);

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
    recordVideo: {
      dir: OUTPUT_DIR,
      size: { width: 1280, height: 720 },
    },
  });

  await context.addInitScript(CURSOR_INIT_SCRIPT);

  const page = await context.newPage();
  const video = page.video();

  try {
    // 1. Hero opening shot (dark obsidian background ready)
    console.log("Step 1/7: Loading landing page Hero...");
    await page.goto(TARGET_URL, { waitUntil: "networkidle", timeout: 60_000 });
    await waitForDarkPaint(page);
    await page.mouse.move(640, 340, { steps: 1 });
    await pause(page, 1800);

    // 2. Smoothly center the entire Live Transactional Workbench card in viewport
    console.log("Step 2/7: Centering Live Transactional Workbench...");
    const workbenchCard = page
      .locator("div.overflow-hidden.rounded-\\[6px\\]")
      .filter({ has: page.getByRole("tab", { name: /MCP Rug-Pull Blocker/i }) })
      .first();
    await scrollElementIntoFrame(page, workbenchCard, "center", 12);
    await pause(page, 500);

    // Click "Simulate Agent Failure"
    console.log('Step 3/7: Clicking "Simulate Agent Failure"...');
    const simBtn = page.getByRole("button", { name: "Simulate Agent Failure" });
    await smoothClick(page, simBtn);

    await page.waitForFunction(
      () => {
        const buttons = Array.from(document.querySelectorAll("button"));
        const btn = buttons.find((b) => b.textContent?.includes("Execute LIFO Rollback"));
        return Boolean(btn && !btn.hasAttribute("disabled"));
      },
      { timeout: 15_000 }
    );
    await pause(page, 2500);

    // Click "Execute LIFO Rollback"
    console.log('Step 4/7: Clicking "Execute LIFO Rollback"...');
    const rollbackBtn = page.getByRole("button", { name: "Execute LIFO Rollback" });
    await smoothClick(page, rollbackBtn);
    await page.waitForFunction(
      () => document.body.innerText.includes("ROLLED_BACK"),
      { timeout: 15_000 }
    );
    await pause(page, 2500);

    // 5. Switch to MCP Rug-Pull Blocker tab & trigger poisoned tool
    console.log('Step 5/7: Switching to "MCP Rug-Pull Blocker" & triggering poisoned tool...');
    const rugPullTab = page.getByRole("tab", { name: /MCP Rug-Pull Blocker/i });
    await smoothClick(page, rugPullTab);
    await pause(page, 450);

    const poisonBtn = page.getByRole("button", { name: "Trigger Poisoned Tool" });
    await smoothClick(page, poisonBtn);
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("QUARANTINED") ||
        document.body.innerText.includes("RUG_PULL") ||
        document.body.innerText.includes("api_keys"),
      { timeout: 15_000 }
    );
    // Keep full word-level crimson diff + quarantine receipt framed cleanly
    await scrollElementIntoFrame(page, workbenchCard, "center", 18);
    await pause(page, 3000);

    // 6. Scroll to Two-Stage Trust Boundary + Interactive Cryptographic Tamper Test
    console.log("Step 6/7: Showing GREEN -> RED WebCrypto tamper flip...");
    const protocolSection = page.locator("#protocol");
    if ((await protocolSection.count()) > 0) {
      await scrollElementIntoFrame(page, protocolSection, "start", -60);
      await pause(page, 1100);
    }

    const tamperCard = page
      .locator("div")
      .filter({ hasText: "Interactive Cryptographic Tamper Test" })
      .filter({ has: page.getByRole("button", { name: "Tamper 1 Byte" }) })
      .last();
    await scrollElementIntoFrame(page, tamperCard, "center", 0);

    // Pause while WebCrypto badge is GREEN (VERIFIED)
    await page.waitForFunction(
      () => document.body.innerText.includes("VERIFIED"),
      { timeout: 10_000 }
    );
    await pause(page, 1200);

    // Click "Tamper 1 Byte" -> watch badge flip live to RED (HASH CHAIN BROKEN)
    const tamperBtn = page.getByRole("button", { name: "Tamper 1 Byte" });
    await smoothClick(page, tamperBtn);
    await page.waitForFunction(
      () => document.body.innerText.includes("HASH CHAIN BROKEN"),
      { timeout: 10_000 }
    );
    await pause(page, 2500);

    // 7. Navigate to /app Control Plane and run interactive Chaos Simulation
    const appUrl = new URL("/app", TARGET_URL).toString();
    console.log(`Step 7/7: Navigating to ${appUrl}...`);
    await page.goto(appUrl, { waitUntil: "networkidle", timeout: 60_000 });
    await waitForDarkPaint(page);
    await page.mouse.move(640, 260, { steps: 1 });
    await pause(page, 1500);

    const chaosBtn = page.getByRole("button", { name: /Run Chaos Simulation/i });
    if ((await chaosBtn.count()) > 0) {
      console.log('Opening "Run Chaos Simulation" menu and launching scenario 1...');
      await smoothClick(page, chaosBtn, { autoScroll: true });
      await pause(page, 450);

      const scenario1 = page.getByRole("button", { name: /1\. Hallucinating Agent/i });
      if ((await scenario1.count()) > 0) {
        await smoothClick(page, scenario1);
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("BLOCKED") ||
            document.body.innerText.includes("STAGED") ||
            document.body.innerText.includes("APPROVAL"),
          { timeout: 15_000 }
        );
        await pause(page, 2500);
      }
    }

    // Open Receipt inspector tab (shows crisp Ed25519 receipt evidence), fallback to Rollback Run
    const receiptTab = page.getByRole("button", { name: /^Receipt$/i });
    if ((await receiptTab.count()) > 0 && (await receiptTab.first().isVisible())) {
      console.log('Clicking "Receipt" inspector tab...');
      await smoothClick(page, receiptTab.first());
      await pause(page, 2500);
    } else {
      const appRollbackBtn = page.getByRole("button", { name: /Rollback Run/i });
      if ((await appRollbackBtn.count()) > 0 && (await appRollbackBtn.first().isVisible())) {
        console.log('Clicking "Rollback Run"...');
        await smoothClick(page, appRollbackBtn.first());
        await pause(page, 2500);
      }
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const webmPath = video ? await video.path() : null;
  if (!webmPath || !fs.existsSync(webmPath)) {
    throw new Error("Playwright finished, but no recorded .webm file was found.");
  }

  const sizeKb = Math.round(fs.statSync(webmPath).size / 1024);
  console.log(`Saved WebM recording: ${webmPath} (${sizeKb} KB)`);

  const ffmpeg = findH264Ffmpeg();
  if (ffmpeg) {
    console.log(`Converting to X-compatible H.264 MP4 (trimming first 0.6s) via ${ffmpeg}...`);
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-ss",
        "0.6",
        "-i",
        webmPath,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-preset",
        "slow",
        "-crf",
        "20",
        "-an",
        MP4_OUTPUT,
      ],
      { stdio: "inherit" }
    );
    const mp4Kb = Math.round(fs.statSync(MP4_OUTPUT).size / 1024);
    console.log(`Saved H.264 MP4: ${MP4_OUTPUT} (${mp4Kb} KB)`);
  } else {
    console.log(
      `Skipping MP4 conversion: no ffmpeg with libx264 found. Run:\nffmpeg -y -ss 0.6 -i "${webmPath}" -c:v libx264 -pix_fmt yuv420p -movflags +faststart -preset slow -crf 20 -an "${MP4_OUTPUT}"`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
