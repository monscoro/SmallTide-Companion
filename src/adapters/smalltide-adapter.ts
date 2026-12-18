/**
 * SmallTide HTTP adapter — talks to an UNMODIFIED SmallTide server via its
 * public OpenAI-compatible HTTP/SSE/JSON surface only (Startup §§3.1, 4, 9).
 * No source patching, no injection, no fork. Anything the stock API does not
 * expose is reported as a capability gap, never worked around by modifying
 * upstream.
 */

import type {
  EngineCapabilities,
  EngineIdentity,
  GenerationEvent,
  GenerationRequest,
  GenerationSettings,
  ModelInfo,
} from "../contracts/engine.js";
import type { TelemetryCursor, TelemetrySnapshot } from "../contracts/telemetry.js";
import { detectProfile, profileCapabilities } from "./capabilities.js";
import { UnsupportedCapabilityError, type EngineAdapter } from "./engine-adapter.js";
import { iterateSseData, parseChatChunk, streamBytes } from "./sse.js";
import { buildExpertMapQuery, normalizeExpertMap } from "../telemetry/normalization.js";

export interface SmallTideAdapterOptions {
  /** Optional server-side API key, forwarded upstream. Never logged. */
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export class SmallTideAdapter implements EngineAdapter {
  readonly #apiKey?: string;
  readonly #fetch: typeof fetch;
  #identityCache?: EngineIdentity;
  #capabilitiesCache?: EngineCapabilities;
  #profileCache?: EngineIdentity["profile"];

  constructor(
    public baseUrl: string,
    options: SmallTideAdapterOptions = {},
  ) {
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetchFn ?? fetch;
  }

  #url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, "")}${path}`;
  }

  #headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {}),
      ...extra,
    };
  }

  async #getJson(path: string, signal?: AbortSignal): Promise<unknown> {
    const res = await this.#fetch(this.#url(path), {
      headers: this.#headers(),
      signal,
      
    });
    if (!res.ok) {
      throw new Error(`Upstream ${path} responded ${res.status}`);
    }
    return res.json();
  }

  async getIdentity(): Promise<EngineIdentity> {
    if (this.#identityCache) return this.#identityCache;
    let servedModel: string | undefined;
    let profile: EngineIdentity["profile"] = "unknown";
    try {
      const health = (await this.#getJson("/health")) as Record<string, unknown>;
      if (typeof health.model === "string") servedModel = health.model;
    } catch {
      /* health is best-effort; models below may still identify the engine */
    }
    try {
      const models = await this.listModels();
      servedModel ??= models[0]?.id;
    } catch {
      /* remain unknown; capabilities will say so explicitly */
    }
    profile = detectProfile(servedModel);
    if (profile === "unknown") {
      // The expert-map payload names the engine ("inkling2"/"qwen4") directly.
      try {
        const snap = await this.getTelemetry({ routeSeq: 0, eventSeq: 0 });
        profile = detectProfile(servedModel, snap.engine);
        servedModel ??= snap.model;
      } catch {
        /* unsupported or unreachable — stays unknown */
      }
    }
    this.#profileCache = profile;
    this.#identityCache = {
      kind: "smalltide",
      profile,
      servedModel,
      baseUrl: this.baseUrl,
    };
    return this.#identityCache;
  }

  /** Forget cached identity/capabilities (e.g. after upstream URL change). */
  resetCache(): void {
    this.#identityCache = undefined;
    this.#capabilitiesCache = undefined;
    this.#profileCache = undefined;
  }

  async getCapabilities(): Promise<EngineCapabilities> {
    if (this.#capabilitiesCache) return this.#capabilitiesCache;
    const identity = await this.getIdentity();
    this.#capabilitiesCache = profileCapabilities(identity.profile);
    return this.#capabilitiesCache;
  }

  async listModels(): Promise<ModelInfo[]> {
    const data = (await this.#getJson("/v1/models")) as {
      data?: Array<{ id?: string; object?: string; owned_by?: string }>;
    };
    return (data.data ?? []).map((m) => ({
      id: String(m.id ?? ""),
      object: m.object,
      ownedBy: m.owned_by,
    }));
  }

  /**
   * Map companion settings to the wire format of the detected profile.
   * Fields the profile does not support are dropped HERE (and the recorder
   * marks them as requested-but-not-sent), instead of relying on upstream
   * silently ignoring them.
   */
  buildWireSettings(settings: GenerationSettings): Record<string, unknown> {
    const profile = this.#profileCache ?? "unknown";
    const caps = profileCapabilities(profile).capabilities;
    const supported = (id: string) => caps[id]?.state === "supported";
    const wire: Record<string, unknown> = {};
    const put = (id: string, key: string, value: unknown) => {
      if (value !== undefined && (supported(id) || profile === "unknown")) wire[key] = value;
    };
    put("param.temperature", "temperature", settings.temperature);
    put("param.thinkingTemperature", "thinking_temperature", settings.thinkingTemperature);
    put("param.topP", "top_p", settings.topP);
    put("param.topK", "top_k", settings.topK);
    put("param.seed", "seed", settings.seed);
    put("param.maxTokens", "max_tokens", settings.maxTokens);
    put("param.repetitionPenalty", "repetition_penalty", settings.repetitionPenalty);
    put("param.reasoningBudget", "reasoning_budget", settings.reasoningBudget);
    put("param.cachePrompt", "cache_prompt", settings.cachePrompt);
    put("param.stop", "stop", settings.stop);
    return wire;
  }

  async *generate(
    request: GenerationRequest,
    signal?: AbortSignal,
  ): AsyncIterable<GenerationEvent> {
    // Resolve the profile first so unsupported fields are never sent blindly.
    await this.getCapabilities();
    const body = {
      model: request.model,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.reasoningContent ? { reasoning_content: m.reasoningContent } : {}),
        ...(m.toolCalls && m.toolCalls.length > 0
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: tc.arguments },
              })),
            }
          : {}),
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
      })),
      stream: true,
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
      ...this.buildWireSettings(request.settings),
    };
    const res = await this.#fetch(this.#url("/v1/chat/completions"), {
      method: "POST",
      headers: this.#headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
      signal,
      
    });
    if (!res.ok || !res.body) {
      let detail = "";
      try {
        detail = (await res.text()).slice(0, 500);
      } catch {
        /* ignore */
      }
      throw new Error(`Upstream chat completions responded ${res.status}${detail ? `: ${detail}` : ""}`);
    }
    let sawDone = false;
    for await (const data of iterateSseData(streamBytes(res.body))) {
      for (const event of parseChatChunk(data)) {
        if (event.type === "done") sawDone = true;
        yield event;
      }
    }
    if (!sawDone) {
      yield { type: "done", finishReason: null };
    }
  }

  async getTelemetry(cursor?: TelemetryCursor): Promise<TelemetrySnapshot> {
    const res = await this.#fetch(this.#url(`/v1/expert-map${buildExpertMapQuery(cursor)}`), {
      headers: this.#headers(),
      
    });
    if (res.status === 404) {
      throw new UnsupportedCapabilityError(
        "expertMap.json",
        "Upstream does not expose /v1/expert-map (e.g. GLM-5 server flavour).",
      );
    }
    if (!res.ok) {
      throw new Error(`Upstream /v1/expert-map responded ${res.status}`);
    }
    // Raw payload is preserved verbatim; schema-version judgement is the
    // collector's job (it records notes instead of rewriting raw data).
    return normalizeExpertMap(await res.json());
  }

  async getRuntimeState(): Promise<Record<string, unknown>> {
    const res = await this.#fetch(this.#url("/v1/tide/stats"), {
      headers: this.#headers(),
      
    });
    if (res.status === 404) {
      throw new UnsupportedCapabilityError("runtime.stats", "Upstream does not expose /v1/tide/stats.");
    }
    if (!res.ok) throw new Error(`Upstream /v1/tide/stats responded ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }
}
