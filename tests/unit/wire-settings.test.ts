import { describe, expect, it } from "vitest";
import { SmallTideAdapter } from "../../src/adapters/smalltide-adapter.js";

/** Stub fetch that identifies the engine by served model id. */
function stubFetch(modelId: string): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const jsonResponse = (obj: unknown) =>
      ({
        ok: true,
        status: 200,
        json: async () => obj,
        text: async () => JSON.stringify(obj),
      }) as Response;
    if (url.endsWith("/health")) return jsonResponse({ status: "ok", model: modelId });
    if (url.endsWith("/v1/models")) {
      return jsonResponse({ object: "list", data: [{ id: modelId, object: "model" }] });
    }
    return jsonResponse({});
  }) as typeof fetch;
}

const settings = {
  temperature: 0.6,
  thinkingTemperature: 1.0,
  topP: 0.9,
  topK: 40,
  seed: 42,
  maxTokens: 512,
  repetitionPenalty: 1.1,
  reasoningBudget: 4096,
  cachePrompt: false,
  stop: ["END"],
};

describe("buildWireSettings (capability-gated)", () => {
  it("Qwen4: forwards seed + reasoning_budget, full set", async () => {
    const adapter = new SmallTideAdapter("http://upstream", { fetchFn: stubFetch("qwen4-35b-a3b") });
    await adapter.getCapabilities();
    const wire = adapter.buildWireSettings(settings);
    expect(wire.seed).toBe(42);
    expect(wire.reasoning_budget).toBe(4096);
    expect(wire.thinking_temperature).toBe(1.0);
    expect(wire.cache_prompt).toBe(false);
    expect(wire.stop).toEqual(["END"]);
  });

  it("Inkling-2: seed and reasoning_budget are NEVER sent (silently ignored upstream)", async () => {
    const adapter = new SmallTideAdapter("http://upstream", { fetchFn: stubFetch("inkling-2-mini") });
    await adapter.getCapabilities();
    const wire = adapter.buildWireSettings(settings);
    expect(wire).not.toHaveProperty("seed");
    expect(wire).not.toHaveProperty("reasoning_budget");
    expect(wire.temperature).toBe(0.6);
    expect(wire.top_k).toBe(40);
  });

  it("GLM-5: only temperature/top_p/max_tokens/cache_prompt survive", async () => {
    const adapter = new SmallTideAdapter("http://upstream", { fetchFn: stubFetch("glm-5.3-flash") });
    await adapter.getCapabilities();
    const wire = adapter.buildWireSettings(settings);
    expect(Object.keys(wire).sort()).toEqual(
      ["cache_prompt", "max_tokens", "temperature", "top_p"].sort(),
    );
  });
});
