import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonExperimentStore } from "../../src/experiments/store.js";
import type { ExperimentRun } from "../../src/contracts/experiment.js";

let dir: string;
let store: JsonExperimentStore;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "stc-store-"));
  store = new JsonExperimentStore(dir);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fakeRun(experimentId: string): ExperimentRun {
  return {
    schemaVersion: 1,
    id: "run-1",
    experimentId,
    createdAt: new Date().toISOString(),
    engine: { kind: "mock", profile: "mock", simulated: true },
    input: {
      messages: [{ role: "user", content: "hi" }],
      frozenAt: new Date().toISOString(),
    },
    requestedSettings: { temperature: 0.6 },
    output: { content: "hello", reasoning: "", chunkCount: 1, generatedChars: 5 },
    telemetry: {
      quality: "unsupported",
      correlation: "none",
      correlationNote: "test",
      suspectedRestart: false,
      gapsDetected: 0,
      collectionNotes: [],
      collectedAt: [],
      routes: [],
      events: [],
      rawSnapshots: [],
    },
    interventions: [],
    status: "completed",
  };
}

describe("JsonExperimentStore", () => {
  it("persists experiments and runs across instances", async () => {
    const exp = await store.createExperiment({
      title: "t",
      frozenInput: {
        messages: [{ role: "user", content: "hi" }],
        frozenAt: new Date().toISOString(),
      },
      baselineSettings: { temperature: 0.6 },
    });
    await store.addRun(fakeRun(exp.id));

    const reloaded = new JsonExperimentStore(dir);
    const exps = await reloaded.listExperiments();
    expect(exps).toHaveLength(1);
    expect(exps[0].runIds).toContain("run-1");
    const runs = await reloaded.listRuns(exp.id);
    expect(runs[0].output.content).toBe("hello");

    const exported = await reloaded.exportExperiment(exp.id);
    expect(exported?.runs).toHaveLength(1);
  });

  it("deletes runs with their experiment link", async () => {
    const exp = (await store.listExperiments())[0];
    expect(await store.deleteRun("run-1")).toBe(true);
    expect(await store.listRuns(exp.id)).toHaveLength(0);
    expect(await store.deleteExperiment(exp.id)).toBe(true);
    expect(await store.listExperiments()).toHaveLength(0);
  });

  it("marks runs left running by a previous process as failed", async () => {
    const exp = await store.createExperiment({
      title: "interrupted",
      frozenInput: {
        messages: [{ role: "user", content: "hi" }],
        frozenAt: new Date().toISOString(),
      },
      baselineSettings: { temperature: 0.6 },
    });
    const interrupted = { ...fakeRun(exp.id), id: "run-running", status: "running" as const };
    const finished = { ...fakeRun(exp.id), id: "run-done" };
    await store.addRun(interrupted);
    await store.addRun(finished);

    expect(await store.reconcileInterruptedRuns()).toBe(1);
    const runs = await store.listRuns(exp.id);
    const reconciled = runs.find((r) => r.id === "run-running")!;
    expect(reconciled.status).toBe("failed");
    expect(reconciled.cancelledVia).toBe("companion-restart");
    expect(reconciled.error).toContain("interrupted");
    expect(reconciled.completedAt).toBeTruthy();
    expect(runs.find((r) => r.id === "run-done")?.status).toBe("completed");
    // Idempotent: nothing left to reconcile.
    expect(await store.reconcileInterruptedRuns()).toBe(0);
  });

  it("keeps one pattern-space fit per experiment", async () => {
    const exp = (await store.listExperiments())[0];
    const base = {
      schemaVersion: 1,
      experimentId: exp.id,
      createdAt: new Date().toISOString(),
      grid: { layerRows: 1, expertsPerLayer: 2 },
      runIds: ["a", "b"],
      excluded: [],
      components: 1,
      eigenvalues: [1],
      explainedVarianceRatio: [1],
      mean: [0.5, 0.5],
      axes: [[1, 0]],
      note: "test",
    };
    await store.savePatternSpaceFit({ ...base, id: "fit-1" });
    await store.savePatternSpaceFit({ ...base, id: "fit-2" });
    expect((await store.getPatternSpaceFit(exp.id))?.id).toBe("fit-2");
    await store.deleteExperiment(exp.id);
    expect(await store.getPatternSpaceFit(exp.id)).toBeUndefined();
  });
});
