/**
 * Integration test: companion server ↔ mock SmallTide HTTP upstream.
 * No GPU, no model weights — the upstream is a small node:http fake that
 * faithfully implements the verified surface (/health, /v1/models,
 * /v1/chat/completions SSE, /v1/expert-map v3).
 */
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCompanionApp } from "../../src/server/app.js";

let upstream: Server;
let upstreamUrl: string;
let chatHits = 0;
let routeSeq = 0;
/** When true the fake upstream answers chat completions with 500, simulating a crashed engine. */
let failChat = false;

let companion: ReturnType<typeof createCompanionApp>;
let base: string;
let dataDir: string;

function mockUpstream(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (obj: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === "/health") return json({ status: "ok", model: "qwen4-35b-a3b" });
    if (url.pathname === "/v1/models") {
      return json({ object: "list", data: [{ id: "qwen4-35b-a3b", object: "model", owned_by: "smalltide" }] });
    }
    if (url.pathname === "/expert-map") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end("<html>stock expert map</html>");
    }
    if (url.pathname === "/v1/expert-map") {
      routeSeq++;
      return json({
        version: 3,
        boot: 777,
        model: "qwen4-35b-a3b",
        engine: "qwen4",
        sampled_at: Date.now() / 1000,
        busy: true,
        stale: false,
        layers: [0, 1],
        experts_per_layer: 4,
        physical_layers: 2,
        total_experts: 8,
        state_names: ["not_loaded", "resident", "hot", "loading"],
        counts: { not_loaded: 4, resident: 4, hot: 0, loading: 0 },
        states: ["1100", "1010"],
        states_hash: `h${routeSeq}`,
        has_demand: false,
        demand: null,
        events: [],
        event_seq: 0,
        event_kinds: ["", "hot read"],
        routes: [
          { seq: routeSeq, age_ms: 1, lane: 0, pos: routeSeq, token: null, k: 2, experts: [0, 1, 2, 3], share: [600, 400, 500, 500], missed: "0000" },
        ],
        route_seq: routeSeq,
        tokens_shown: false,
      });
    }
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      chatHits++;
      if (failChat) {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "simulated upstream crash" }));
      }
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
        const hasSeed = "seed" in parsed;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const frames = [
          { choices: [{ delta: { reasoning_content: "thinking " }, finish_reason: null }] },
          { choices: [{ delta: { content: "Hello " }, finish_reason: null }] },
          { choices: [{ delta: { content: `world${hasSeed ? " (seeded)" : ""}` }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
        ];
        let i = 0;
        const tick = () => {
          if (i < frames.length) {
            res.write(`data: ${JSON.stringify(frames[i])}\n\n`);
            i++;
            setTimeout(tick, 15);
          } else {
            res.write("data: [DONE]\n\n");
            res.end();
          }
        };
        tick();
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no address");
  return `http://127.0.0.1:${addr.port}`;
}

async function consumeChatStream(body: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(`${base}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)) as Record<string, unknown>);
}

beforeAll(async () => {
  upstream = mockUpstream();
  upstreamUrl = await listen(upstream);
  dataDir = await mkdtemp(join(tmpdir(), "stc-it-"));
  companion = createCompanionApp({
    upstreamUrl,
    mock: false,
    dataDir,
    distDir: join(dataDir, "no-dist"),
    pollIntervalMs: 20,
  });
  base = await listen(companion.server);
}, 30000);

afterAll(async () => {
  companion.server.close();
  upstream.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("companion API against mock SmallTide upstream", () => {
  it("discovers health + capabilities for the qwen4 profile (seed supported)", async () => {
    const health = (await (await fetch(`${base}/api/health`)).json()) as Record<string, unknown>;
    expect(health.status).toBe("ok");
    const caps = (await (await fetch(`${base}/api/capabilities`)).json()) as {
      identity: { profile: string };
      capabilities: { capabilities: Record<string, { state: string }> };
    };
    expect(caps.identity.profile).toBe("qwen4");
    expect(caps.capabilities.capabilities["param.seed"].state).toBe("supported");
    expect(caps.capabilities.capabilities["expertMap.json"].state).toBe("supported");
  });

  it("proxies the stock expert-map page and JSON same-origin", async () => {
    const page = await fetch(`${base}/expert-map`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("stock expert map");
    const data = await fetch(`${base}/v1/expert-map?since=0`);
    expect(data.status).toBe(200);
    const json = (await data.json()) as { version: number };
    expect(json.version).toBe(3);
  });

  it("records a streamed chat run with window-only telemetry correlation", async () => {
    const createRes = await fetch(`${base}/api/experiments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "integration",
        messages: [{ role: "user", content: "Say hello" }],
        settings: { temperature: 0.6, seed: 7 },
      }),
    });
    expect(createRes.status).toBe(201);
    const exp = (await createRes.json()) as { id: string };

    const hitsBefore = chatHits;
    const events = await consumeChatStream({
      experimentId: exp.id,
      settings: { temperature: 0.6, seed: 7 },
    });
    const content = events
      .filter((e) => e.type === "content")
      .map((e) => String(e.text))
      .join("");
    expect(content).toContain("Hello");
    expect(content).toContain("(seeded)"); // seed was forwarded for qwen4 profile
    expect(chatHits).toBe(hitsBefore + 1);

    const completed = events.find((e) => e.type === "run-completed");
    expect(completed).toBeTruthy();
    const runId = String(completed!.runId);
    const run = (await (await fetch(`${base}/api/runs/${runId}`)).json()) as {
      status: string;
      output: { content: string; reasoning: string };
      telemetry: {
        correlation: string;
        routes: unknown[];
        rawSnapshots: unknown[];
        quality: string;
        latestSnapshot?: { expertsPerLayer?: number };
      };
      requestedSettings: Record<string, unknown>;
    };
    expect(run.status).toBe("completed");
    expect(run.output.content).toContain("world");
    expect(run.output.reasoning).toContain("thinking");
    expect(run.requestedSettings.seed).toBe(7);
    expect(run.telemetry.correlation).toBe("window-only");
    expect(run.telemetry.routes.length).toBeGreaterThan(0);
    expect(run.telemetry.rawSnapshots.length).toBeGreaterThan(0);

    // Replay is a pure read.
    const hitsBeforeReplay = chatHits;
    const replay = (await (await fetch(`${base}/api/runs/${runId}/replay`)).json()) as {
      inferenceTriggered: boolean;
    };
    expect(replay.inferenceTriggered).toBe(false);
    expect(chatHits).toBe(hitsBeforeReplay);

    // M5 slice 1: routing features are a pure read over the recording.
    const featRes = await fetch(`${base}/api/runs/${runId}/routing-features?vector=1`);
    expect(featRes.status).toBe(200);
    const features = (await featRes.json()) as {
      empty: boolean;
      routeCount: number;
      layerRows: number;
      expertsPerLayer: number | null;
      distinctCells: number;
      windowComplete: boolean | null;
      notes: string[];
      vector: { values: number[] } | null;
    };
    expect(chatHits).toBe(hitsBeforeReplay); // no inference was triggered
    expect(features.empty).toBe(false);
    expect(features.routeCount).toBe(run.telemetry.routes.length);
    expect(features.windowComplete).toBe(true);
    expect(features.notes.join(" ")).toContain("not a semantic contribution");
    // The grid is taken from the recorded snapshot — never assumed.
    expect(features.expertsPerLayer).toBe(run.telemetry.latestSnapshot?.expertsPerLayer);
    expect(features.vector?.values).toHaveLength(features.layerRows * (features.expertsPerLayer ?? 0));
    expect(features.vector?.values.filter((v) => v !== 0)).toHaveLength(features.distinctCells);
    expect((await fetch(`${base}/api/runs/not-a-run/routing-features`)).status).toBe(404);

    // Repeat ×2 via controller job, then compare + export.
    const jobRes = await fetch(`${base}/api/experiments/${exp.id}/repeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 2, settings: { temperature: 0.6, seed: 7 } }),
    });
    expect(jobRes.status).toBe(202);
    const job = (await jobRes.json()) as { id: string };
    for (let i = 0; i < 50; i++) {
      const status = (await (await fetch(`${base}/api/jobs/${job.id}`)).json()) as { status: string };
      if (status.status === "completed") break;
      if (status.status === "failed") throw new Error("repeat job failed");
      await new Promise((r) => setTimeout(r, 100));
    }
    const expNow = (await (await fetch(`${base}/api/experiments`)).json()) as Array<{
      runs: Array<{ id: string }>;
    }>;
    const runs = expNow[0].runs;
    expect(runs.length).toBe(3);

    const compareRes = await fetch(`${base}/api/runs/${runs[0].id}/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ withRunId: runs[1].id }),
    });
    expect(compareRes.status).toBe(200);
    const comparison = (await compareRes.json()) as {
      text: { editSimilarity: number };
      routingSimilarity: {
        cosine: number | null;
        meanLayerTotalVariation: number | null;
        note: string;
      };
    };
    expect(comparison.text.editSimilarity).toBeGreaterThan(0.5);
    expect(comparison.routingSimilarity.cosine).toBeGreaterThan(0);
    expect(comparison.routingSimilarity.cosine).toBeLessThanOrEqual(1);
    expect(comparison.routingSimilarity.meanLayerTotalVariation).toBeGreaterThanOrEqual(0);
    expect(comparison.routingSimilarity.meanLayerTotalVariation).toBeLessThanOrEqual(1);
    expect(comparison.routingSimilarity.note).toContain("Association only");

    const exported = (await (await fetch(`${base}/api/experiments/${exp.id}/export`)).json()) as {
      experiment: { id: string };
      runs: unknown[];
    };
    expect(exported.experiment.id).toBe(exp.id);
    expect(exported.runs).toHaveLength(3);

    // M5 slice 2: fit a Pattern Space over the runs, persisted and re-readable.
    interface PatternSpace {
      fit: {
        id: string;
        grid: { layerRows: number; expertsPerLayer: number };
        runIds: string[];
        components: number;
        explainedVarianceRatio: number[];
        note: string;
      } | null;
      points: Array<{ runId: string; scores: number[]; inFit: boolean }>;
    }
    const fitRes = await fetch(`${base}/api/experiments/${exp.id}/pattern-space`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ components: 2 }),
    });
    expect(fitRes.status).toBe(201);
    const space = (await fitRes.json()) as PatternSpace;
    expect(space.fit?.runIds).toHaveLength(3);
    expect(space.fit?.grid).toEqual({ layerRows: 2, expertsPerLayer: 4 });
    expect(space.fit?.components).toBeLessThanOrEqual(2);
    expect(space.points.filter((p) => p.inFit)).toHaveLength(3);
    for (const ratio of space.fit?.explainedVarianceRatio ?? []) {
      expect(ratio).toBeGreaterThanOrEqual(0);
      expect(ratio).toBeLessThanOrEqual(1);
    }
    expect(space.fit?.note).toContain("NOT the model's latent space");

    const reread = (await (await fetch(`${base}/api/experiments/${exp.id}/pattern-space`)).json()) as PatternSpace;
    expect(reread.fit?.id).toBe(space.fit?.id); // persisted, not refitted
    expect(reread.points).toHaveLength(space.points.length);

    // A run recorded AFTER the fit is projected into the same space (inFit false).
    const lateJob = await fetch(`${base}/api/experiments/${exp.id}/repeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 1 }),
    });
    const late = (await lateJob.json()) as { id: string };
    for (let i = 0; i < 50; i++) {
      const status = (await (await fetch(`${base}/api/jobs/${late.id}`)).json()) as { status: string };
      if (status.status === "completed") break;
      if (status.status === "failed") throw new Error("late repeat job failed");
      await new Promise((r) => setTimeout(r, 100));
    }
    const withLate = (await (await fetch(`${base}/api/experiments/${exp.id}/pattern-space`)).json()) as PatternSpace;
    expect(withLate.fit?.id).toBe(space.fit?.id); // the space did not change
    expect(withLate.points).toHaveLength(4);
    expect(withLate.points.filter((p) => !p.inFit)).toHaveLength(1);

    // Fitting an experiment without runs is refused with a readable reason.
    const emptyExp = (await (
      await fetch(`${base}/api/experiments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "empty", messages: [{ role: "user", content: "x" }] }),
      })
    ).json()) as { id: string };
    const refused = await fetch(`${base}/api/experiments/${emptyExp.id}/pattern-space`, { method: "POST" });
    expect(refused.status).toBe(400);
    expect(String(((await refused.json()) as { error: string }).error)).toContain("No completed runs");
  });

  it("a failed run fails the job and stops further steps instead of reporting completion", async () => {
    const createRes = await fetch(`${base}/api/experiments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "failure", messages: [{ role: "user", content: "fail please" }] }),
    });
    const exp = (await createRes.json()) as { id: string };
    failChat = true;
    try {
      const jobRes = await fetch(`${base}/api/experiments/${exp.id}/repeat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count: 3 }),
      });
      const job = (await jobRes.json()) as { id: string };
      let state: { status: string; completed: number; error?: string } | undefined;
      for (let i = 0; i < 50; i++) {
        state = (await (await fetch(`${base}/api/jobs/${job.id}`)).json()) as typeof state;
        if (state && state.status !== "running" && state.status !== "queued") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(state?.status).toBe("failed");
      expect(state?.completed).toBe(0);
      expect(String(state?.error)).toMatch(/crash|failed|error/i);
      // The loop stopped after the first failed step: exactly one run exists.
      const experiments = (await (await fetch(`${base}/api/experiments`)).json()) as Array<{
        id: string;
        runs: Array<{ status: string }>;
      }>;
      const runs = experiments.find((e) => e.id === exp.id)?.runs ?? [];
      expect(runs).toHaveLength(1);
      expect(runs[0].status).toBe("failed");
    } finally {
      failChat = false;
    }
  });

  it("presets: builtins seeded, own CRUD works, builtins immutable", async () => {
    const list = (await (await fetch(`${base}/api/presets`)).json()) as Array<{ id: string; builtin: boolean }>;
    expect(list.some((p) => p.id === "builtin-balanced" && p.builtin)).toBe(true);

    const createRes = await fetch(`${base}/api/presets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Integration preset", settings: { temperature: 0.3 }, scope: "experiment" }),
    });
    expect(createRes.status).toBe(201);
    const mine = (await createRes.json()) as { id: string; scope: string; settings: { temperature: number } };
    expect(mine.settings.temperature).toBe(0.3);
    expect(mine.scope).toBe("experiment");

    const updBuiltin = await fetch(`${base}/api/presets/builtin-balanced`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { temperature: 0.1 } }),
    });
    expect(updBuiltin.status).toBe(409);

    const updMine = await fetch(`${base}/api/presets/${mine.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { temperature: 0.4 } }),
    });
    expect(updMine.status).toBe(200);

    const delBuiltin = await fetch(`${base}/api/presets/builtin-balanced`, { method: "DELETE" });
    expect(delBuiltin.status).toBe(409);

    const delMine = await fetch(`${base}/api/presets/${mine.id}`, { method: "DELETE" });
    expect(delMine.status).toBe(200);
  });

  it("web tools are disabled unless explicitly enabled (403)", async () => {
    const tools = (await (await fetch(`${base}/api/tools`)).json()) as { enabled: boolean; tools: unknown[] };
    expect(tools.enabled).toBe(false);
    expect(tools.tools).toEqual([]);
    const exec = await fetch(`${base}/api/tools/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "web_search", args: { query: "x" } }),
    });
    expect(exec.status).toBe(403);
  });

  it("refuses cross-origin mutating API calls", async () => {
    const res = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      body: JSON.stringify({ upstreamUrl: "http://127.0.0.1:8000" }),
    });
    expect(res.status).toBe(403);
  });
});
