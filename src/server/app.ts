/**
 * Companion HTTP server: same-origin frontend + backend (Startup §4).
 *
 *  - `/api/*`            companion API (health, capabilities, config, chat
 *                        streaming, experiments, runs, jobs, telemetry, export)
 *  - `/expert-map`       PROXY of the stock SmallTide page (allowlisted)
 *  - `/v1/expert-map`    PROXY of the stock telemetry JSON (allowlisted) —
 *                        same-origin placement makes the stock page's own
 *                        relative fetch work inside our iframe panel.
 *  - everything else     built frontend from `dist/`
 *
 * No unrestricted proxy: upstream mutations (tide config, overlay reload,
 * host jobs, debug endpoints) are deliberately NOT exposed in the MVP.
 * Generation is streamed without buffering; browser disconnect propagates
 * an AbortSignal upstream (labelled client-abort, never as engine-verified
 * cancellation).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { MockEngineAdapter } from "../adapters/mock-adapter.js";
import { streamBytes } from "../adapters/sse.js";
import { SmallTideAdapter } from "../adapters/smalltide-adapter.js";
import { UnsupportedCapabilityError, type EngineAdapter } from "../adapters/engine-adapter.js";
import type { GenerationSettings } from "../contracts/engine.js";
import type { TelemetryRecord } from "../contracts/telemetry.js";
import { compareTexts } from "../analysis/variance.js";
import {
  extractRoutingFeatures,
  routingSimilarity,
  routingVector,
  type RoutingFeatureInput,
} from "../analysis/features.js";
import { observedRoutingEntropy, routingOverlap } from "../analysis/routing.js";
import { ExperimentController } from "../experiments/controller.js";
import { RunRecorder } from "../experiments/recorder.js";
import { JsonExperimentStore } from "../experiments/store.js";
import {
  buildPatternSpace,
  projectRunIntoFit,
  toPatternSpaceFit,
} from "../experiments/pattern-space.js";
import {
  PATTERN_SPACE_SCHEMA_VERSION,
  type PatternSpaceFit,
  type PatternSpacePoint,
  type PatternSpaceView,
} from "../contracts/experiment.js";
import { checkMutatingRequest, validateUpstreamUrl } from "./security.js";
import { executeWebTool, WEB_TOOL_DEFINITIONS } from "./webtools.js";

export interface CompanionConfig {
  upstreamUrl: string;
  mock: boolean;
  dataDir: string;
  distDir: string;
  pollIntervalMs?: number;
  apiKey?: string;
  allowNonLoopback?: boolean;
  /** Opt-in web research tools (outbound fetches). Default off. */
  webTools?: boolean;
}

export interface CompanionApp {
  server: Server;
  store: JsonExperimentStore;
  controller: ExperimentController;
  getAdapter(): EngineAdapter;
  setUpstreamUrl(url: string): string;
  isMock(): boolean;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 2_000_000) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function sseSend(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

/** Recorded telemetry → feature-extraction input; grid from the latest snapshot when known. */
function routingFeatureInput(telemetry: TelemetryRecord): RoutingFeatureInput {
  return {
    routes: telemetry.routes,
    expertsPerLayer: telemetry.latestSnapshot?.expertsPerLayer,
    quality: telemetry.quality,
    gapsDetected: telemetry.gapsDetected,
  };
}

function runSummary(run: Awaited<ReturnType<JsonExperimentStore["getRun"]>>) {
  if (!run) return undefined;
  return {
    id: run.id,
    experimentId: run.experimentId,
    label: run.label,
    status: run.status,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    requestedSettings: run.requestedSettings,
    contentChars: run.output.content.length,
    reasoningChars: run.output.reasoning.length,
    finishReason: run.output.finishReason ?? null,
    telemetryQuality: run.telemetry.quality,
    correlation: run.telemetry.correlation,
    simulated: run.engine.simulated ?? run.telemetry.simulated ?? false,
    error: run.error,
  };
}

export function createCompanionApp(config: CompanionConfig): CompanionApp {
  const store = new JsonExperimentStore(config.dataDir);
  let adapter: EngineAdapter = config.mock
    ? new MockEngineAdapter()
    : new SmallTideAdapter(config.upstreamUrl, { apiKey: config.apiKey });
  let recorder = new RunRecorder(adapter, store, config.pollIntervalMs);
  let controller = new ExperimentController(store, recorder);

  /** Persisted fit + every current run projected into it (pure reads, no inference). */
  async function patternSpaceView(
    experimentId: string,
    fit: PatternSpaceFit | null,
  ): Promise<PatternSpaceView> {
    if (!fit) return { fit: null, points: [], unprojectable: [] };
    const points: PatternSpacePoint[] = [];
    const unprojectable: PatternSpaceView["unprojectable"] = [];
    for (const run of await store.listRuns(experimentId)) {
      const projected = projectRunIntoFit(fit, run);
      if ("reason" in projected) {
        unprojectable.push({ runId: run.id, ...(run.label ? { label: run.label } : {}), reason: projected.reason });
        continue;
      }
      points.push({
        runId: run.id,
        ...(run.label ? { label: run.label } : {}),
        status: run.status,
        quality: run.telemetry?.quality ?? "unknown",
        scores: projected.scores,
        inFit: fit.runIds.includes(run.id),
      });
    }
    return { fit, points, unprojectable };
  }

  const app: CompanionApp = {
    server: undefined as unknown as Server,
    store,
    controller,
    getAdapter: () => adapter,
    isMock: () => config.mock,
    setUpstreamUrl(url: string): string {
      const normalized = validateUpstreamUrl(url);
      if (config.mock) {
        throw new Error("Mock mode: upstream URL is fixed to the simulated adapter");
      }
      adapter = new SmallTideAdapter(normalized, { apiKey: config.apiKey });
      recorder = new RunRecorder(adapter, store, config.pollIntervalMs);
      controller = new ExperimentController(store, recorder);
      config.upstreamUrl = normalized;
      return normalized;
    },
  };

  async function handleChatStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const settings = (body.settings ?? {}) as GenerationSettings;
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const experimentId = typeof body.experimentId === "string" ? body.experimentId : undefined;
    try {
      if (experimentId) {
        const experiment = await store.getExperiment(experimentId);
        if (!experiment) {
          sseSend(res, { type: "error", message: `Unknown experiment ${experimentId}` });
          res.end();
          return;
        }
        const run = await recorder.execute(experiment, {
          settings,
          label: typeof body.runLabel === "string" ? body.runLabel : undefined,
          signal: abort.signal,
          onRunCreated: (runId) => sseSend(res, { type: "run-created", runId }),
          onEvent: (event) => {
            if (!abort.signal.aborted) sseSend(res, event);
          },
        });
        sseSend(res, {
          type: "run-completed",
          runId: run.id,
          status: run.status,
          telemetryQuality: run.telemetry.quality,
          correlation: run.telemetry.correlation,
          error: run.error,
        });
      } else {
        const messages = Array.isArray(body.messages) ? body.messages : [];
        for await (const event of adapter.generate(
          {
            messages: messages as never,
            settings,
            // Tools are only forwarded on the ephemeral chat path; recorded
            // experiment runs stay tool-free (live external data cannot be
            // frozen into a reproducible run record — see README).
            tools: Array.isArray(body.tools) ? (body.tools as never) : undefined,
          },
          abort.signal,
        )) {
          if (abort.signal.aborted) break;
          sseSend(res, event);
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        sseSend(res, { type: "error", message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      res.end();
    }
  }

  async function proxyStockExpertMap(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (config.mock) {
      if (url.pathname === "/v1/expert-map") {
        const snap = await adapter.getTelemetry?.({ routeSeq: 0, eventSeq: 0 });
        sendJson(res, 200, snap?.raw ?? {});
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><title>Stock expert map (simulated)</title>" +
          "<body style='font-family:system-ui'><h1>Stock SmallTide expert map — SIMULATED</h1>" +
          "<p>In mock mode there is no upstream page. The companion-owned panel and " +
          "<code>/v1/expert-map</code> also return simulated data, labelled as such.</p></body>",
      );
      return;
    }
    const upstream = `${config.upstreamUrl.replace(/\/$/, "")}${url.pathname}${url.search}`;
    const headers: Record<string, string> = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    const upstreamRes = await fetch(upstream, { headers });
    const contentType = upstreamRes.headers.get("content-type") ?? "application/octet-stream";
    res.writeHead(upstreamRes.status, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    if (upstreamRes.body) {
      for await (const chunk of streamBytes(upstreamRes.body)) {
        res.write(chunk);
      }
    }
    res.end();
    void req;
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const distDir = resolve(config.distDir);
    let path = decodeURIComponent(url.pathname);
    if (path === "/") path = "/index.html";
    const filePath = resolve(join(distDir, normalize(path)));
    if (filePath !== distDir && !filePath.startsWith(distDir + sep)) {
      sendError(res, 400, "Invalid path");
      return;
    }
    try {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error("not a file");
      const data = await readFile(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
      });
      res.end(data);
    } catch {
      // SPA fallback for extensionless GETs that accept HTML.
      if (req.method === "GET" && (req.headers.accept ?? "").includes("text/html")) {
        try {
          const data = await readFile(join(distDir, "index.html"));
          res.writeHead(200, { "Content-Type": MIME[".html"] });
          res.end(data);
          return;
        } catch {
          /* fall through to 404 with setup hint */
        }
      }
      sendError(res, 404, "Not found. Did you run `npm run build`?");
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";
      const isMutating = method === "POST" || method === "DELETE" || method === "PUT";

      if (url.pathname.startsWith("/api/") && isMutating) {
        const guardError = checkMutatingRequest({
          hostHeader: req.headers.host,
          originHeader: req.headers.origin,
          allowNonLoopback: config.allowNonLoopback ?? false,
        });
        if (guardError) {
          sendError(res, 403, guardError);
          return;
        }
      }

      // --- Stock expert map proxy (explicit allowlist, same-origin) ---
      if (method === "GET" && (url.pathname === "/expert-map" || url.pathname === "/v1/expert-map")) {
        await proxyStockExpertMap(req, res, url);
        return;
      }

      if (!url.pathname.startsWith("/api/")) {
        await serveStatic(req, res, url);
        return;
      }

      const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
      const route = parts[1];

      if (route === "health" && method === "GET") {
        let identity: unknown;
        try {
          identity = await Promise.race([
            adapter.getIdentity(),
            new Promise((r) => setTimeout(() => r({ kind: config.mock ? "mock" : "smalltide", profile: "unknown", unreachable: true }), 2500)),
          ]);
        } catch {
          identity = { kind: config.mock ? "mock" : "smalltide", profile: "unknown", unreachable: true };
        }
        sendJson(res, 200, {
          status: "ok",
          version: "0.1.0",
          mock: config.mock,
          webTools: config.webTools ?? false,
          upstreamUrl: config.mock ? "(mock adapter)" : config.upstreamUrl,
          identity,
        });
        return;
      }

      if (route === "capabilities" && method === "GET") {
        const identity = await adapter.getIdentity().catch(() => undefined);
        const capabilities = await adapter.getCapabilities().catch(() => undefined);
        const models = await adapter.listModels().catch(() => []);
        sendJson(res, 200, { identity, capabilities, models });
        return;
      }

      if (route === "config" && method === "POST") {
        const body = await readJsonBody(req);
        const upstreamUrl = typeof body.upstreamUrl === "string" ? body.upstreamUrl : "";
        try {
          const normalized = app.setUpstreamUrl(upstreamUrl);
          sendJson(res, 200, { upstreamUrl: normalized });
        } catch (err) {
          sendError(res, 400, err instanceof Error ? err.message : String(err));
        }
        return;
      }

      if (route === "runtime" && method === "GET") {
        try {
          if (typeof adapter.getRuntimeState !== "function") {
            sendError(res, 501, "Runtime state unsupported by adapter");
            return;
          }
          sendJson(res, 200, await adapter.getRuntimeState());
        } catch (err) {
          if (err instanceof UnsupportedCapabilityError) sendError(res, 501, err.message);
          else sendError(res, 502, err instanceof Error ? err.message : String(err));
        }
        return;
      }

      if (route === "telemetry" && parts[2] === "latest" && method === "GET") {
        try {
          if (typeof adapter.getTelemetry !== "function") {
            sendJson(res, 200, { quality: "unsupported", routes: [], events: [] });
            return;
          }
          sendJson(res, 200, await adapter.getTelemetry({ routeSeq: 0, eventSeq: 0 }));
        } catch (err) {
          if (err instanceof UnsupportedCapabilityError) {
            sendJson(res, 200, { quality: "unsupported", routes: [], events: [], note: err.message });
          } else {
            sendError(res, 502, err instanceof Error ? err.message : String(err));
          }
        }
        return;
      }

      if (route === "tools") {
        if (method === "GET" && parts.length === 2) {
          sendJson(res, 200, {
            enabled: Boolean(config.webTools),
            tools: config.webTools ? WEB_TOOL_DEFINITIONS : [],
          });
          return;
        }
        if (method === "POST" && parts[2] === "execute") {
          if (!config.webTools) {
            sendError(
              res,
              403,
              "Web research tools are disabled on this companion. Restart with --webtools (or STC_WEB_TOOLS=1) to enable outbound fetches.",
            );
            return;
          }
          const body = await readJsonBody(req);
          const tool = typeof body.tool === "string" ? body.tool : "";
          const args = (body.args ?? {}) as Record<string, unknown>;
          sendJson(res, 200, await executeWebTool(tool, args));
          return;
        }
        sendError(res, 404, "Unknown tools route");
        return;
      }

      if (route === "chat" && parts[2] === "stream" && method === "POST") {
        await handleChatStream(req, res);
        return;
      }

      if (route === "presets") {
        const presetErrorStatus = (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          return msg.includes("Built-in") || msg.includes("already exists") ? 409 : 400;
        };
        if (method === "GET" && parts.length === 2) {
          sendJson(res, 200, await store.listPresets());
          return;
        }
        if (method === "POST" && parts.length === 2) {
          const body = await readJsonBody(req);
          try {
            const preset = await store.createPreset(
              typeof body.name === "string" ? body.name : "",
              (body.settings ?? {}) as GenerationSettings,
              body.scope === "experiment" ? "experiment" : "generation",
            );
            sendJson(res, 201, preset);
          } catch (err) {
            sendError(res, presetErrorStatus(err), err instanceof Error ? err.message : String(err));
          }
          return;
        }
        if (method === "PUT" && parts[2]) {
          const body = await readJsonBody(req);
          try {
            const updated = await store.updatePreset(
              parts[2],
              (body.settings ?? {}) as GenerationSettings,
            );
            if (!updated) return sendError(res, 404, "Unknown preset");
            sendJson(res, 200, updated);
          } catch (err) {
            sendError(res, presetErrorStatus(err), err instanceof Error ? err.message : String(err));
          }
          return;
        }
        if (method === "DELETE" && parts[2]) {
          try {
            const ok = await store.deletePreset(parts[2]);
            sendJson(res, ok ? 200 : 404, ok ? { deleted: parts[2] } : { error: "Unknown preset" });
          } catch (err) {
            sendError(res, presetErrorStatus(err), err instanceof Error ? err.message : String(err));
          }
          return;
        }
        sendError(res, 404, "Unknown presets route");
        return;
      }

      if (route === "experiments") {
        if (method === "GET" && parts.length === 2) {
          const experiments = await store.listExperiments();
          const out = [];
          for (const exp of experiments) {
            const runs = await store.listRuns(exp.id);
            out.push({ ...exp, runs: runs.map(runSummary) });
          }
          sendJson(res, 200, out);
          return;
        }
        if (method === "POST" && parts.length === 2) {
          const body = await readJsonBody(req);
          const messages = Array.isArray(body.messages) ? body.messages : [];
          const systemPrompt = typeof body.systemPrompt === "string" ? body.systemPrompt : "";
          const frozenMessages = [
            ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
            ...(messages as Array<{ role: string; content: string }>),
          ];
          const experiment = await store.createExperiment({
            title: typeof body.title === "string" && body.title ? body.title : "Untitled experiment",
            frozenInput: {
              messages: frozenMessages,
              contextNote: typeof body.contextNote === "string" ? body.contextNote : undefined,
              frozenAt: new Date().toISOString(),
            },
            baselineSettings: (body.settings ?? {}) as GenerationSettings,
            variedVariables: Array.isArray(body.variedVariables)
              ? (body.variedVariables as string[])
              : [],
          });
          sendJson(res, 201, experiment);
          return;
        }
        const experimentId = parts[2];
        if (experimentId && method === "GET" && parts.length === 3) {
          const exp = await store.getExperiment(experimentId);
          if (!exp) return sendError(res, 404, "Unknown experiment");
          const runs = await store.listRuns(exp.id);
          sendJson(res, 200, { ...exp, runs: runs.map(runSummary) });
          return;
        }
        if (experimentId && method === "DELETE" && parts.length === 3) {
          const ok = await store.deleteExperiment(experimentId);
          sendJson(res, ok ? 200 : 404, ok ? { deleted: experimentId } : { error: "Unknown experiment" });
          return;
        }
        if (experimentId && parts[3] === "export" && method === "GET") {
          const data = await store.exportExperiment(experimentId);
          if (!data) return sendError(res, 404, "Unknown experiment");
          const payload = JSON.stringify(data, null, 2);
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="experiment-${experimentId}.json"`,
            "Content-Length": Buffer.byteLength(payload),
          });
          res.end(payload);
          return;
        }
        if (experimentId && parts[3] === "pattern-space" && method === "GET" && parts.length === 4) {
          const exp = await store.getExperiment(experimentId);
          if (!exp) return sendError(res, 404, "Unknown experiment");
          const fit = (await store.getPatternSpaceFit(experimentId)) ?? null;
          sendJson(res, 200, await patternSpaceView(experimentId, fit));
          return;
        }
        if (experimentId && parts[3] === "pattern-space" && method === "POST" && parts.length === 4) {
          const exp = await store.getExperiment(experimentId);
          if (!exp) return sendError(res, 404, "Unknown experiment");
          const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
          try {
            const runs = await store.listRuns(experimentId);
            const components = Number(body.components) > 0 ? Math.floor(Number(body.components)) : 3;
            const build = buildPatternSpace(runs, components);
            if (!build.ok) return sendError(res, 400, build.error);
            const fit = toPatternSpaceFit(
              randomUUID(),
              experimentId,
              new Date().toISOString(),
              PATTERN_SPACE_SCHEMA_VERSION,
              build,
            );
            await store.savePatternSpaceFit(fit);
            // Same read path as GET, so the stored (rounded) fit is what you see.
            sendJson(res, 201, await patternSpaceView(experimentId, fit));
          } catch (err) {
            sendError(res, 400, err instanceof Error ? err.message : String(err));
          }
          return;
        }
        if (experimentId && method === "POST" && parts.length === 4) {
          const action = parts[3];
          const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}));
          try {
            if (action === "baseline") {
              sendJson(res, 202, await controller.runBaseline(experimentId));
            } else if (action === "repeat") {
              sendJson(res, 202, await controller.runRepeat(experimentId, {
                count: Number(body.count ?? 1),
                settings: body.settings as GenerationSettings | undefined,
                labelPrefix: typeof body.labelPrefix === "string" ? body.labelPrefix : undefined,
              }));
            } else if (action === "sweep") {
              sendJson(res, 202, await controller.runSweep(experimentId, {
                param: body.param as keyof GenerationSettings,
                values: Array.isArray(body.values) ? (body.values as number[]) : [],
                trialsPerSetting: body.trialsPerSetting ? Number(body.trialsPerSetting) : undefined,
                settings: body.settings as GenerationSettings | undefined,
              }));
            } else if (action === "prompt-variants") {
              sendJson(res, 202, await controller.runPromptVariants(
                experimentId,
                (body.variants ?? []) as never,
              ));
            } else {
              sendError(res, 404, `Unknown experiment action ${action}`);
            }
          } catch (err) {
            sendError(res, 400, err instanceof Error ? err.message : String(err));
          }
          return;
        }
        sendError(res, 404, "Unknown experiments route");
        return;
      }

      if (route === "runs") {
        const runId = parts[2];
        if (runId && method === "GET" && parts.length === 3) {
          const run = await store.getRun(runId);
          if (!run) return sendError(res, 404, "Unknown run");
          sendJson(res, 200, run);
          return;
        }
        if (runId && method === "DELETE" && parts.length === 3) {
          const ok = await store.deleteRun(runId);
          sendJson(res, ok ? 200 : 404, ok ? { deleted: runId } : { error: "Unknown run" });
          return;
        }
        if (runId && parts[3] === "replay" && method === "GET") {
          const run = await store.getRun(runId);
          if (!run) return sendError(res, 404, "Unknown run");
          // Replay is a pure read: it must never trigger inference (§13).
          sendJson(res, 200, { mode: "replay", inferenceTriggered: false, run });
          return;
        }
        if (runId && parts[3] === "compare" && method === "POST") {
          const body = await readJsonBody(req);
          const withRunId = typeof body.withRunId === "string" ? body.withRunId : "";
          const a = await store.getRun(runId);
          const b = await store.getRun(withRunId);
          if (!a || !b) return sendError(res, 404, "Unknown run in comparison");
          sendJson(res, 200, {
            a: runSummary(a),
            b: runSummary(b),
            text: compareTexts(a.output.content, b.output.content),
            routing: routingOverlap(a.telemetry.routes, b.telemetry.routes),
            routingSimilarity: routingSimilarity(
              extractRoutingFeatures(routingFeatureInput(a.telemetry)),
              extractRoutingFeatures(routingFeatureInput(b.telemetry)),
            ),
            entropyA: observedRoutingEntropy(a.telemetry.routes),
            entropyB: observedRoutingEntropy(b.telemetry.routes),
            note: "Comparison of recorded observations. Associations only — later routing differences may be consequences of earlier output divergence, not its cause.",
          });
          return;
        }
        if (runId && parts[3] === "routing-features" && method === "GET") {
          const run = await store.getRun(runId);
          if (!run) return sendError(res, 404, "Unknown run");
          // Pure read over the recording (M5 slice 1) — never triggers inference.
          const features = extractRoutingFeatures(routingFeatureInput(run.telemetry));
          if (url.searchParams.get("vector") !== "1") {
            sendJson(res, 200, features);
            return;
          }
          const grid =
            features.expertsPerLayer && !features.empty
              ? { layerRows: features.layerRows, expertsPerLayer: features.expertsPerLayer }
              : null;
          sendJson(res, 200, {
            ...features,
            // Row-major shares over the run's own grid (slice 2 fits a shared grid).
            vector: grid
              ? {
                  layerRows: grid.layerRows,
                  expertsPerLayer: grid.expertsPerLayer,
                  values: Array.from(routingVector(features, grid)),
                }
              : null,
          });
          return;
        }
        sendError(res, 404, "Unknown runs route");
        return;
      }

      if (route === "jobs") {
        if (method === "GET" && parts.length === 2) {
          sendJson(res, 200, controller.listJobs());
          return;
        }
        if (method === "POST" && parts[2] && parts[3] === "cancel") {
          const job = controller.requestCancel(parts[2]);
          if (!job) return sendError(res, 404, "Unknown job");
          sendJson(res, 200, job);
          return;
        }
        if (method === "GET" && parts[2]) {
          const job = controller.getJob(parts[2]);
          if (!job) return sendError(res, 404, "Unknown job");
          sendJson(res, 200, job);
          return;
        }
      }

      sendError(res, 404, "Unknown API route");
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 500, err instanceof Error ? err.message : String(err));
      } else {
        res.end();
      }
    }
  });

  app.server = server;
  return app;
}
