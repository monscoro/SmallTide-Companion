#!/usr/bin/env node
/**
 * SmallTide Companion — local server entry point.
 *
 *   node dist-server/server/main.js [--mock] [--port 8080] [--upstream http://127.0.0.1:8000] [--data ./data]
 *
 * Env: STC_PORT, STC_HOST, STC_UPSTREAM_URL (or SMALLTIDE_BASE_URL),
 * STC_DATA_DIR, STC_POLL_MS, SMALLTIDE_COMPANION_MOCK=1, STC_UPSTREAM_API_KEY,
 * STC_ALLOW_NONLOOPBACK=1 (explicit opt-in, prints a loud warning).
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCompanionApp } from "./app.js";
import { isLoopbackHostname, validateUpstreamUrl } from "./security.js";

function argValue(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const here = dirname(fileURLToPath(import.meta.url)); // dist-server/server
const mock =
  process.argv.includes("--mock") || process.env.SMALLTIDE_COMPANION_MOCK === "1";
const webTools =
  process.argv.includes("--webtools") || process.env.STC_WEB_TOOLS === "1";
const port = Number(argValue("--port") ?? process.env.STC_PORT ?? 8080);
const host = argValue("--host") ?? process.env.STC_HOST ?? "127.0.0.1";
const rawUpstream =
  argValue("--upstream") ??
  process.env.STC_UPSTREAM_URL ??
  process.env.SMALLTIDE_BASE_URL ??
  "http://127.0.0.1:8000";
const upstreamUrl = validateUpstreamUrl(rawUpstream);
const dataDir = resolve(argValue("--data") ?? process.env.STC_DATA_DIR ?? "data");
const distDir = resolve(here, "..", "..", "dist");
const allowNonLoopback = process.env.STC_ALLOW_NONLOOPBACK === "1";

if (!isLoopbackHostname(host) && !allowNonLoopback) {
  console.error(
    `Refusing to bind non-loopback host ${host}. The companion proxies a local inference ` +
      "engine (including its expert-map telemetry); bind loopback by default. " +
      "Set STC_ALLOW_NONLOOPBACK=1 only with full understanding of the exposure.",
  );
  process.exit(2);
}
if (!isLoopbackHostname(host)) {
  console.error("WARNING: STC_ALLOW_NONLOOPBACK=1 — companion is network-exposed. Token text in telemetry may leak upstream behaviour; prompts/recordings are sensitive local data.");
}

const app = createCompanionApp({
  upstreamUrl,
  mock,
  dataDir,
  distDir,
  pollIntervalMs: Number(process.env.STC_POLL_MS ?? 250),
  apiKey: process.env.STC_UPSTREAM_API_KEY || undefined,
  allowNonLoopback,
  webTools,
});

// A restarted companion has no in-memory jobs, so a stored "running" run is an
// interrupted leftover. Mark it failed instead of showing it as running forever.
const reconciled = await app.store.reconcileInterruptedRuns();
if (reconciled > 0) {
  console.log(
    `Marked ${reconciled} interrupted run(s) (still "running" from a previous process) as failed.`,
  );
}

app.server.listen(port, host, () => {
  console.log(`SmallTide Companion ${mock ? "(MOCK / SIMULATED data)" : ""} listening on http://${host}:${port}`);
  if (!mock) console.log(`Upstream SmallTide (unmodified): ${upstreamUrl}`);
  if (webTools) {
    console.log("Web research tools ENABLED (--webtools): the companion will fetch public web pages on tool calls from the chat UI. Results are live external data and are not recorded into experiments.");
  }
  console.log(`Experiment data: ${dataDir}`);
});
