/**
 * Deterministic mock engine adapter.
 *
 * Development and automated tests must not require model weights or a GPU
 * (Startup §8). Everything here is SIMULATED and labelled as such in every
 * identity/capability/telemetry payload. A fixed `seed` (or the settings
 * combination) deterministically drives the synthetic output variation so
 * repeat/sweep/replay flows can be exercised end-to-end offline.
 */

import type {
  EngineCapabilities,
  EngineIdentity,
  GenerationEvent,
  GenerationRequest,
  ModelInfo,
} from "../contracts/engine.js";
import type { TelemetryCursor, TelemetrySnapshot } from "../contracts/telemetry.js";
import { profileCapabilities } from "./capabilities.js";
import type { EngineAdapter } from "./engine-adapter.js";

/** Small deterministic PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const ANSWER_FRAGMENTS = [
  "The mock engine", " routes this prompt through", " a synthetic expert map.",
  " Temperature changes the wording slightly here —", " by design of the simulator.",
  " Every token on this page is fabricated.", " Replay must never imply inference.",
  " Observation quality is shown instead of invented certainty.",
];

export class MockEngineAdapter implements EngineAdapter {
  readonly #layers = Array.from({ length: 8 }, (_, i) => i * 2);
  readonly #expertsPerLayer = 64;
  #routeSeq = 0;
  #eventSeq = 0;
  #generateCalls = 0;
  #lastSeedKey = "";

  constructor(private readonly boot: string | number = 1_700_000_000_000) {}

  async getIdentity(): Promise<EngineIdentity> {
    return {
      kind: "mock",
      profile: "mock",
      servedModel: "mock-smalltide (simulated)",
      verifiedAgainst: undefined,
      simulated: true,
    };
  }

  async getCapabilities(): Promise<EngineCapabilities> {
    return { ...profileCapabilities("mock"), simulated: true };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: "mock-smalltide (simulated)", object: "model", ownedBy: "smalltide-companion" }];
  }

  async *generate(
    request: GenerationRequest,
    signal?: AbortSignal,
  ): AsyncIterable<GenerationEvent> {
    this.#generateCalls++;
    const s = request.settings;
    const seedKey = `${s.seed ?? "noseed"}|${s.temperature ?? ""}|${s.topP ?? ""}|${s.topK ?? ""}|${request.messages.map((m) => m.content).join("\n").slice(0, 400)}`;
    this.#lastSeedKey = seedKey;
    const rng = mulberry32(hashString(seedKey) ^ (s.seed ?? 0));
    const temp = s.temperature ?? 0.6;
    const words = 6 + Math.floor(rng() * 10) + Math.round(temp * 4);
    yield { type: "reasoning", text: "[SIMULATED reasoning] " };
    for (let i = 0; i < words; i++) {
      if (signal?.aborted) return;
      const frag = ANSWER_FRAGMENTS[Math.floor(rng() * ANSWER_FRAGMENTS.length)];
      // Advance synthetic telemetry so the recorder sees routes during generation.
      this.#routeSeq += 1;
      yield { type: "content", text: frag };
      await new Promise((r) => setTimeout(r, 5));
    }
    yield {
      type: "done",
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: words, totalTokens: 12 + words },
    };
  }

  async getTelemetry(cursor?: TelemetryCursor): Promise<TelemetrySnapshot> {
    const since = cursor?.routeSeq ?? 0;
    const routes: TelemetrySnapshot["routes"] = [];
    const rng = mulberry32(this.#routeSeq * 2654435761 + 97);
    for (let seq = since + 1; seq <= this.#routeSeq && seq <= since + 50; seq++) {
      const picks = this.#layers.flatMap((layer, row) =>
        Array.from({ length: 2 }, () => ({
          layerRow: row,
          layer,
          expert: Math.floor(rng() * this.#expertsPerLayer),
          sharePermille: Math.round(rng() * 500),
          missed: rng() < 0.05,
        })),
      );
      routes.push({
        seq,
        ageMs: 0,
        lane: 0,
        pos: seq,
        tokenId: null,
        tokenText: "[SIMULATED]",
        k: 2,
        picks,
      });
    }
    this.#eventSeq += routes.length > 0 ? 1 : 0;
    const states = this.#layers.map(() =>
      Array.from({ length: this.#expertsPerLayer }, (_, i) => (i % 7 === 0 ? "1" : "0")).join(""),
    );
    const raw = {
      _simulated: true,
      version: 3,
      boot: this.boot,
      model: "mock-smalltide (simulated)",
      engine: "mock",
      seedKey: this.#lastSeedKey,
      routes: routes.map((r) => ({ seq: r.seq, pos: r.pos, k: r.k })),
      route_seq: this.#routeSeq,
      event_seq: this.#eventSeq,
    };
    return {
      schemaVersion: 3,
      boot: this.boot,
      model: "mock-smalltide (simulated)",
      engine: "mock",
      sampledAt: Date.now() / 1000,
      busy: routes.length > 0,
      stale: false,
      tokensShown: true,
      layers: this.#layers,
      expertsPerLayer: this.#expertsPerLayer,
      physicalLayers: this.#layers.length,
      totalExperts: this.#layers.length * this.#expertsPerLayer,
      stateNames: ["not_loaded", "resident", "hot", "loading"],
      counts: { not_loaded: 0, resident: routes.length, hot: 0, loading: 0 },
      states,
      statesHash: "mock",
      hasDemand: false,
      demand: null,
      routes,
      routeSeq: this.#routeSeq,
      events: [],
      eventSeq: this.#eventSeq,
      eventKinds: ["", "hot read", "inline rescue", "adaptation", "preload", "predicted read", "rescue not kept"],
      raw,
      simulated: true,
    };
  }

  async getRuntimeState(): Promise<Record<string, unknown>> {
    return { _simulated: true, mock: true, generateCalls: this.#generateCalls };
  }
}
