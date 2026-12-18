/**
 * Compatibility profiles per SmallTide server flavour.
 *
 * Every entry below is derived from upstream *source* at the verified
 * revision (see docs/compatibility/UPSTREAM_BASELINE.md) — never from a
 * successful HTTP response, because some servers silently ignore unknown
 * request fields. Runtime verification against a live server is tracked
 * separately in the capability matrix and starts as "not yet verified".
 */

import type {
  Capability,
  EngineCapabilities,
  EngineProfile,
  GenerationSettings,
} from "../contracts/engine.js";

export const VERIFIED_UPSTREAM_REVISION = "f9173c853eb1bab9fc7a08751cce20fca47ffd98";
const SRC = `source-verified @ upstream ${VERIFIED_UPSTREAM_REVISION.slice(0, 7)} lineage (local checkout f36f4aa); runtime not yet verified`;

function cap(state: Capability["state"], scope?: Capability["scope"], note?: string): Capability {
  return scope ? { state, scope, note } : { state, note };
}

/** Detect the profile from served-model / engine strings reported upstream. */
export function detectProfile(servedModel?: string, engine?: string): EngineProfile {
  const hay = `${servedModel ?? ""} ${engine ?? ""}`.toLowerCase();
  if (hay.includes("qwen")) return "qwen4";
  if (hay.includes("inkling")) return "inkling2";
  if (hay.includes("glm")) return "glm5";
  return "unknown";
}

const BASE: Record<string, Capability> = {
  "health": cap("supported", "read-only", SRC),
  "models.list": cap("supported", "read-only", SRC),
  "chat.streaming": cap("supported", "per-request", SRC),
  "chat.nonstreaming": cap("supported", "per-request", SRC),
  "param.temperature": cap("supported", "per-request", SRC),
  "param.topP": cap("supported", "per-request", SRC),
  "param.maxTokens": cap("supported", "per-request", SRC),
  // No upstream server echoes effective sampling settings in responses.
  "runtime.effectiveSettingsAck": cap(
    "unsupported",
    "read-only",
    "No acknowledgement of effective sampling settings found in upstream responses; requested vs. effective stays distinct.",
  ),
  // Routes carry seq/lane/pos/token but no request id → window correlation only.
  "telemetry.requestId": cap(
    "unsupported",
    "read-only",
    "Expert-map routes have no request id upstream; run correlation is window-only (see ST-GAP-001).",
  ),
};

export function profileCapabilities(profile: EngineProfile): EngineCapabilities {
  const caps: Record<string, Capability> = { ...BASE };
  const defaults: Partial<GenerationSettings> = {};
  switch (profile) {
    case "inkling2": {
      Object.assign(caps, {
        "expertMap.page": cap("supported", "read-only", SRC),
        "expertMap.json": cap("supported", "read-only", `Schema version 3; ${SRC}`),
        "expertMap.tokenText": cap("supported", "read-only", "Route token text only exposed to loopback peers upstream."),
        "runtime.stats": cap("supported", "read-only", SRC),
        "completions": cap("supported", "per-request", SRC),
        "param.thinkingTemperature": cap("supported", "per-request", "Default is variant/env dependent (0.9 stock, 1.1 *-noloop*, SMALLTIDE_THINKING_TEMPERATURE override)."),
        "param.topK": cap("supported", "per-request", "Absent → 40; 0 → no limit."),
        "param.seed": cap("unsupported", "per-request", "ChatCompletionReq has no seed field; unknown fields are silently ignored and the sampler seed is derived per request (unix_secs ^ counter)."),
        "param.reasoningBudget": cap("unsupported", "per-request", "No reasoning-budget knob in the Inkling-2 handler; thinking_temperature is the phase-temperature control."),
        "tools": cap("supported", "per-request", "Tool calls supported upstream; companion sends tools only when web research tools are explicitly enabled."),
        "param.repetitionPenalty": cap("supported", "per-request", SRC),
        "param.cachePrompt": cap("supported", "per-request", SRC),
        "param.stop": cap("supported", "per-request", SRC),
        "request.cancellation": cap("supported", "per-request", "Client disconnect aborts generation (documented in upstream server.rs)."),
      });
      defaults.temperature = 0.6;
      defaults.topP = 0.95;
      defaults.topK = 40;
      break;
    }
    case "qwen4": {
      Object.assign(caps, {
        "expertMap.page": cap("supported", "read-only", SRC),
        "expertMap.json": cap("supported", "read-only", `Schema version 3 (+ decoded_tokens/prefill extras); ${SRC}`),
        "expertMap.tokenText": cap("supported", "read-only", "Route token text only exposed to loopback peers upstream."),
        "runtime.stats": cap("supported", "read-only", SRC),
        "completions": cap("supported", "per-request", SRC),
        "param.thinkingTemperature": cap("supported", "per-request", "Default: temperature if given, else SMALLTIDE_THINKING_TEMPERATURE or 0.93."),
        "param.topK": cap("supported", "per-request", "Absent → 20."),
        "param.seed": cap("supported", "per-request", "seed honoured (u64); absent → time-derived. Determinism not guaranteed by seed alone (batching/speculation)."),
        "param.repetitionPenalty": cap("supported", "per-request", SRC),
        "param.cachePrompt": cap("supported", "per-request", SRC),
        "param.stop": cap("supported", "per-request", SRC),
        "param.reasoningBudget": cap("supported", "per-request", "reasoning_budget/thinking_budget, also via chat_template_kwargs."),
        "tools": cap("supported", "per-request", "Tool calls supported and live-verified to stream delta.tool_calls; companion sends tools only when web research tools are explicitly enabled."),
        "request.cancellation": cap("unknown", "per-request", "Write-failure paths exist; not runtime-verified."),
      });
      defaults.temperature = 0.6;
      defaults.topP = 0.95;
      defaults.topK = 20;
      defaults.thinkingTemperature = 0.93;
      break;
    }
    case "glm5": {
      Object.assign(caps, {
        "expertMap.page": cap("unsupported", "read-only", "No /expert-map route in glm5_server.rs at the verified revision."),
        "expertMap.json": cap("unsupported", "read-only", "No /v1/expert-map route in glm5_server.rs at the verified revision (see ST-GAP-006)."),
        "runtime.stats": cap("unsupported", "read-only", "No /v1/tide/stats route in glm5_server.rs at the verified revision."),
        "completions": cap("unsupported", "per-request", "GLM-5 server exposes chat completions only."),
        "param.thinkingTemperature": cap("unsupported", "per-request", "GLM handler reads temperature/top_p/max_tokens only."),
        "param.topK": cap("unsupported", "per-request", "Not read by the GLM-5 handler; would be silently ignored."),
        "param.seed": cap("unsupported", "per-request", "Sampler RNG seeded internally (created ^ req_id); no seed field read."),
        "param.reasoningBudget": cap("unsupported", "per-request", "GLM handler uses reasoning_effort instead; the companion does not expose it."),
        "tools": cap("supported", "per-request", "GLM handler accepts tools; companion sends tools only when web research tools are explicitly enabled."),
        "param.repetitionPenalty": cap("unsupported", "per-request", "Not read by the GLM-5 handler."),
        "param.cachePrompt": cap("supported", "per-request", SRC),
        "param.stop": cap("unknown", "per-request", "Handler does not obviously read `stop`; not verified."),
        "request.cancellation": cap("unknown", "per-request", "SSE write errors return from the handler; engine-side effect not verified."),
      });
      defaults.temperature = 0.6;
      defaults.topP = 0.95;
      break;
    }
    case "mock": {
      Object.assign(caps, {
        "expertMap.page": cap("supported", "read-only", "Simulated stock page served by the companion in mock mode."),
        "expertMap.json": cap("supported", "read-only", "Simulated v3-shaped telemetry."),
        "expertMap.tokenText": cap("supported", "read-only", "Simulated token text."),
        "runtime.stats": cap("supported", "read-only", "Simulated."),
        "completions": cap("supported", "per-request", "Simulated."),
        "param.thinkingTemperature": cap("supported", "per-request", "Simulated (echoed)."),
        "param.topK": cap("supported", "per-request", "Simulated (echoed)."),
        "param.seed": cap("supported", "per-request", "Simulated: seed deterministically drives mock output variation."),
        "param.reasoningBudget": cap("supported", "per-request", "Simulated (echoed)."),
        "tools": cap("supported", "per-request", "Simulated: mock never emits tool calls; the loop completes in one round."),
        "param.repetitionPenalty": cap("supported", "per-request", "Simulated (echoed)."),
        "param.cachePrompt": cap("supported", "per-request", "Simulated (echoed)."),
        "param.stop": cap("supported", "per-request", "Simulated (echoed)."),
        "request.cancellation": cap("supported", "per-request", "Simulated AbortSignal handling."),
      });
      defaults.temperature = 0.6;
      defaults.topP = 0.95;
      defaults.topK = 20;
      break;
    }
    default: {
      for (const key of Object.keys(caps)) {
        if (key.startsWith("param.") || key.startsWith("expertMap") || key.startsWith("runtime.") || key === "completions" || key === "tools" || key === "request.cancellation") {
          caps[key] = cap("unknown", caps[key].scope, "Engine profile not recognized; capability unknown until identified.");
        }
      }
      caps["param.temperature"] = cap("unknown", "per-request", "Profile unknown.");
      caps["param.topP"] = cap("unknown", "per-request", "Profile unknown.");
      caps["param.maxTokens"] = cap("unknown", "per-request", "Profile unknown.");
      break;
    }
  }
  return {
    profile,
    capabilities: caps,
    defaults,
    simulated: profile === "mock" ? true : undefined,
  };
}
