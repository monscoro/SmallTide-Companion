import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILTIN_PRESETS, JsonExperimentStore } from "../../src/experiments/store.js";

let dir: string;
let store: JsonExperimentStore;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "stc-presets-"));
  store = new JsonExperimentStore(dir);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("settings presets", () => {
  it("seeds built-ins on a fresh store", async () => {
    const presets = await store.listPresets();
    expect(presets.map((p) => p.id)).toEqual(BUILTIN_PRESETS.map((p) => p.id));
    expect(presets.every((p) => p.builtin)).toBe(true);
    expect(presets.filter((p) => p.scope === "generation").length).toBeGreaterThan(0);
    expect(presets.filter((p) => p.scope === "experiment").length).toBeGreaterThan(0);
  });

  it("stores the scope on creation (default generation)", async () => {
    const exp = await store.createPreset("Scoped exp", { temperature: 0.2 }, "experiment");
    expect(exp.scope).toBe("experiment");
    const gen = await store.createPreset("Scoped gen", { temperature: 0.2 });
    expect(gen.scope).toBe("generation");
    await store.deletePreset(exp.id);
    await store.deletePreset(gen.id);
  });

  it("creates, updates and deletes own presets; rejects duplicates", async () => {
    const created = await store.createPreset("My sampler", { temperature: 0.3, seed: 7 });
    expect(created.builtin).toBe(false);
    await expect(store.createPreset("my sampler", {})).rejects.toThrow(/already exists/);
    await expect(store.createPreset("   ", {})).rejects.toThrow(/empty/);

    const updated = await store.updatePreset(created.id, { temperature: 0.4 });
    expect(updated?.settings.temperature).toBe(0.4);

    expect(await store.deletePreset(created.id)).toBe(true);
    expect((await store.listPresets()).some((p) => p.id === created.id)).toBe(false);
  });

  it("built-ins cannot be modified or deleted (save-as is the path)", async () => {
    await expect(store.updatePreset("builtin-balanced", { temperature: 0.1 })).rejects.toThrow(/Built-in/);
    await expect(store.deletePreset("builtin-balanced")).rejects.toThrow(/Built-in/);
    expect(await store.updatePreset("nope", {})).toBeUndefined();
    expect(await store.deletePreset("nope")).toBe(false);
  });

  it("persists across store instances", async () => {
    const mine = await store.createPreset("Persisted", { topP: 0.5 });
    const reloaded = new JsonExperimentStore(dir);
    const presets = await reloaded.listPresets();
    expect(presets.some((p) => p.id === mine.id && p.settings.topP === 0.5)).toBe(true);
    await reloaded.deletePreset(mine.id);
  });
});
