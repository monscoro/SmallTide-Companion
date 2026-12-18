import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EngineAdapter } from "../../src/adapters/engine-adapter.js";
import type { GenerationEvent } from "../../src/contracts/engine.js";
import { RunRecorder } from "../../src/experiments/recorder.js";
import { JsonExperimentStore } from "../../src/experiments/store.js";

/**
 * Regression test from live Qwen4 verification (2026-12-18): upstream emits
 * finish_reason, usage and [DONE] as separate terminal events. The recorder
 * must preserve the real finish/usage instead of letting the trailing bare
 * done event null them out.
 */
describe("RunRecorder terminal-event merging", () => {
  let dir: string;
  let store: JsonExperimentStore;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "stc-rec-"));
    store = new JsonExperimentStore(dir);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("preserves finishReason and usage across split terminal chunks", async () => {
    const events: GenerationEvent[] = [
      { type: "reasoning", text: "thinking " },
      { type: "content", text: "answer" },
      { type: "done", finishReason: "length" },
      { type: "done", finishReason: null, usage: { promptTokens: 36, completionTokens: 256, totalTokens: 292 } },
      { type: "done", finishReason: null }, // the [DONE] frame
    ];
    const adapter: EngineAdapter = {
      async getIdentity() {
        return { kind: "smalltide", profile: "qwen4", servedModel: "qwen4-35b-a3b" };
      },
      async getCapabilities() {
        return { profile: "qwen4", capabilities: {}, defaults: { temperature: 0.6 } };
      },
      async listModels() {
        return [];
      },
      async *generate() {
        yield* events;
      },
      // no getTelemetry → collector reports unsupported; irrelevant here
    };
    const recorder = new RunRecorder(adapter, store, 5);
    const exp = await store.createExperiment({
      title: "recorder-test",
      frozenInput: {
        messages: [{ role: "user", content: "hi" }],
        frozenAt: new Date().toISOString(),
      },
      baselineSettings: {},
    });
    const run = await recorder.execute(exp, { settings: { maxTokens: 256 } });
    expect(run.status).toBe("completed");
    expect(run.output.content).toBe("answer");
    expect(run.output.segments).toEqual([
      { kind: "reasoning", text: "thinking " },
      { kind: "content", text: "answer" },
    ]);
    expect(run.output.finishReason).toBe("length");
    expect(run.output.usage).toMatchObject({ completionTokens: 256, totalTokens: 292 });
    expect(run.telemetry.quality).toBe("unsupported");
  });
});
