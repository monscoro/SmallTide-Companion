/**
 * Smoke test: boots the built companion in --mock mode and walks the main
 * flows over real HTTP (UI, API, recorded stream, repeat job, export).
 * Requires `npm run build` first. Exits non-zero on any failed check.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 18099;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = await mkdtemp(join(tmpdir(), "stc-smoke-"));

const server = spawn(
  process.execPath,
  ["dist-server/server/main.js", "--mock", "--port", String(PORT), "--data", dataDir],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const failures = [];
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures.push(name);
}

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

try {
  check("server starts (mock)", await waitHealth(), serverLog.trim().split("\n")[0] ?? "");

  const ui = await (await fetch(`${BASE}/`)).text();
  check("UI served", ui.includes("SmallTide Companion") && ui.includes("Expert Map"));
  check("recorded-run timeline controls present (M4)", ui.includes("expert-timeline") && ui.includes("expert-run-select"));
  check("timeline compare controls present (M4-2)", ui.includes("expert-compare-select") && ui.includes("expert-compare-view") && ui.includes("Difference map"));
  check("output alignment controls present (M4-3)", ui.includes("expert-align-toggle"));
  check("webtools toggle + presets sidebar present", ui.includes("webtools-toggle") && ui.includes("preset-list"));
  check("preset scope tabs + generation preset bar + capabilities toggle present", ui.includes("preset-tab-generation") && ui.includes("preset-tab-experiment") && ui.includes("gen-preset-select") && ui.includes("capabilities-toggle"));
  check("controls inside experiments + webtools info/per-tool toggles present", ui.indexOf("controls-panel") > ui.indexOf("experiments-panel") && ui.includes("webtools-info") && ui.includes("tool-research_request"));
  check("job progress card + sweep range builder present", ui.includes("job-progress-bar") && ui.includes("sweep-min") && ui.includes("sweep-preview") && ui.includes("exp-feedback"));
  check("workflow stepper + run mode cards + inspect tabs present", ui.includes("workflow-stepper") && ui.includes("step-next-hint") && ui.includes("run-modes") && ui.includes("badge-sweep") && ui.includes("inspect-pane-compare"));
  const jsSrc = ui.match(/\/assets\/[^"]+\.js/)?.[0];
  const js = jsSrc ? await (await fetch(`${BASE}${jsSrc}`)).text() : "";
  check("compare side-by-side diff UI in bundle", js.includes("compare-sync-scroll") && js.includes("diff-del"));
  check("stepper logic in bundle", js.includes("step-next-hint") && js.includes("workflow complete"));
  const toolsInfo = await (await fetch(`${BASE}/api/tools`)).json();
  check("web tools disabled by default (mock, no --webtools)", toolsInfo.enabled === false);
  const toolsExec = await fetch(`${BASE}/api/tools/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool: "web_search", args: { query: "x" } }),
  });
  check("web tool execution refused while disabled (403)", toolsExec.status === 403, `status=${toolsExec.status}`);
  const presets = await (await fetch(`${BASE}/api/presets`)).json();
  check("presets seeded (builtins present)", Array.isArray(presets) && presets.some((p) => p.builtin), `${presets.length} presets`);

  const caps = await (await fetch(`${BASE}/api/capabilities`)).json();
  check("capabilities simulated + seed supported", caps.capabilities?.simulated === true);

  const telemetry = await (await fetch(`${BASE}/api/telemetry/latest`)).json();
  check("telemetry labelled SIMULATED", telemetry.simulated === true && telemetry.raw?._simulated === true);

  const expRes = await fetch(`${BASE}/api/experiments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "smoke",
      messages: [{ role: "user", content: "Hello smoke" }],
      settings: { temperature: 0.6, seed: 42 },
    }),
  });
  const exp = await expRes.json();
  check("experiment created", expRes.status === 201 && Boolean(exp.id));

  const streamRes = await fetch(`${BASE}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ experimentId: exp.id, settings: { temperature: 0.6, seed: 42 } }),
  });
  const streamText = await streamRes.text();
  const events = streamText.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
  const content = events.filter((e) => e.type === "content").map((e) => e.text).join("");
  const done = events.find((e) => e.type === "run-completed");
  check("recorded stream produces content", content.length > 0, `${content.length} chars`);
  check("run-completed carries telemetry quality", Boolean(done?.telemetryQuality), JSON.stringify(done ?? {}));

  const run = await (await fetch(`${BASE}/api/runs/${done.runId}`)).json();
  check("run persisted with window-only correlation", run.telemetry?.correlation === "window-only");
  check("run carries recorded routes for the M4 timeline", (run.telemetry?.routes?.length ?? 0) > 0, `${run.telemetry?.routes?.length ?? 0} routes`);
  check("run records ordered output segments (alignment)", Array.isArray(run.output?.segments) && run.output.segments.length > 0, JSON.stringify((run.output?.segments ?? []).map((s) => s.kind)));
  check("run marked simulated", run.engine?.simulated === true || run.telemetry?.simulated === true);

  const features = await (await fetch(`${BASE}/api/runs/${done.runId}/routing-features`)).json();
  check("routing features extracted from the recording (M5)", features.empty === false && features.routeCount === run.telemetry.routes.length && features.windowComplete === true && features.notes?.some((n) => n.includes("not a semantic contribution")));

  const job = await (await fetch(`${BASE}/api/experiments/${exp.id}/repeat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ count: 2, settings: { temperature: 0.6, seed: 42 } }),
  })).json();
  let jobState;
  for (let i = 0; i < 60; i++) {
    jobState = await (await fetch(`${BASE}/api/jobs/${job.id}`)).json();
    if (jobState.status === "completed" || jobState.status === "failed") break;
    await new Promise((r) => setTimeout(r, 150));
  }
  check("repeat job completes (2 runs)", jobState?.status === "completed" && jobState.completed === 2);

  const space = await (await fetch(`${BASE}/api/experiments/${exp.id}/pattern-space`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ components: 2 }),
  })).json();
  check(
    "pattern space fitted and persisted over recorded runs (M5-2)",
    space.fit?.runIds?.length === 3 &&
      space.points?.length === 3 &&
      space.fit?.note?.includes("NOT the model's latent space") &&
      (space.fit?.explainedVarianceRatio ?? []).every((r) => r >= 0 && r <= 1),
    `${space.fit?.components ?? "?"} component(s)`,
  );
  const spaceAgain = await (await fetch(`${BASE}/api/experiments/${exp.id}/pattern-space`)).json();
  check("pattern space is re-read from storage, not refitted", spaceAgain.fit?.id === space.fit?.id);

  const exported = await (await fetch(`${BASE}/api/experiments/${exp.id}/export`)).json();
  check("export contains 3 runs", exported.runs?.length === 3, `${exported.runs?.length ?? "?"} runs`);

  const stock = await (await fetch(`${BASE}/v1/expert-map`)).text();
  check("stock expert-map proxy (simulated)", stock.includes("_simulated"));
} catch (err) {
  check("smoke walkthrough completes", false, err.stack ?? String(err));
} finally {
  server.kill();
  await rm(dataDir, { recursive: true, force: true });
}

console.log(failures.length === 0 ? "\nSMOKE OK" : `\nSMOKE FAILED: ${failures.join(", ")}`);
process.exit(failures.length === 0 ? 0 : 1);
