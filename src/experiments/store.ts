/**
 * Experiment persistence (Startup §10, ADR-0003).
 *
 * MVP storage is a single versioned JSON document (`data/store.json`) with
 * atomic tmp+rename writes. That keeps the recorded experiment — the primary
 * data object — directly portable and inspectable. A database can replace
 * this behind the same interface when scale demands it; callers never touch
 * the file format.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  EXPERIMENT_SCHEMA_VERSION,
  type Experiment,
  type ExperimentExport,
  type ExperimentRun,
  type FrozenInput,
  type PatternSpaceFit,
  type PresetScope,
  type SettingsPreset,
} from "../contracts/experiment.js";
import type { GenerationSettings } from "../contracts/engine.js";

interface StoreDocument {
  schemaVersion: number;
  experiments: Experiment[];
  runs: ExperimentRun[];
  presets: SettingsPreset[];
  /** One persisted Pattern-Space fit per experiment (M5 slice 2). */
  patternSpaceFits: PatternSpaceFit[];
}

const BUILTIN_AT = "2026-12-18T00:00:00.000Z";

/** Built-in presets (read-only; copy via "save as" under your own name). */
export const BUILTIN_PRESETS: SettingsPreset[] = [
  {
    id: "builtin-balanced",
    name: "Balanced (0.6)",
    settings: { temperature: 0.6, topP: 0.95, maxTokens: 2048 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-greedy",
    name: "Greedy (temperature 0)",
    settings: { temperature: 0, maxTokens: 2048 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-precise",
    name: "Precise (0.2)",
    settings: { temperature: 0.2, topP: 0.9, maxTokens: 2048 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-creative",
    name: "Creative (1.0)",
    settings: { temperature: 1.0, topP: 0.95, maxTokens: 2048 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-long-reasoning",
    name: "Long reasoning (budget 4096)",
    settings: { temperature: 0.7, thinkingTemperature: 1.0, reasoningBudget: 4096, maxTokens: 8192 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-seeded",
    name: "Seeded repeat (seed 42)*",
    settings: { temperature: 0.6, seed: 42, maxTokens: 2048 },
    scope: "generation",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  // Experiment-scoped built-ins: applied as the freeze/job baseline.
  {
    id: "builtin-exp-baseline",
    name: "Experiment baseline (0.6)",
    settings: { temperature: 0.6, topP: 0.95, maxTokens: 4096 },
    scope: "experiment",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-exp-variance",
    name: "Variance study (seeded)*",
    settings: { temperature: 0.6, seed: 42, maxTokens: 4096 },
    scope: "experiment",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
  {
    id: "builtin-exp-sweep",
    name: "Sweep-ready (0.2 baseline)",
    settings: { temperature: 0.2, topP: 0.9, maxTokens: 4096 },
    scope: "experiment",
    builtin: true,
    createdAt: BUILTIN_AT,
  },
];

export class JsonExperimentStore {
  readonly #file: string;
  #doc?: StoreDocument;
  #loadPromise?: Promise<StoreDocument>;
  #saveChain: Promise<void> = Promise.resolve();
  constructor(dataDir: string) {
    this.#file = join(dataDir, "store.json");
  }

  async #load(): Promise<StoreDocument> {
    if (this.#doc) return this.#doc;
    this.#loadPromise ??= (async () => {
      try {
        const text = await readFile(this.#file, "utf8");
        const parsed = JSON.parse(text) as StoreDocument;
        if (!Array.isArray(parsed.experiments) || !Array.isArray(parsed.runs)) {
          throw new Error("store file has unexpected shape");
        }
        // Migration: stores created before presets (or before later
        // built-ins/scopes) existed gain any missing built-ins; presets
        // without a scope are generation-scoped.
        if (!Array.isArray(parsed.patternSpaceFits)) parsed.patternSpaceFits = [];
        if (!Array.isArray(parsed.presets)) {
          parsed.presets = structuredClone(BUILTIN_PRESETS);
        } else {
          for (const preset of parsed.presets) {
            if (preset.scope !== "experiment" && preset.scope !== "generation") {
              preset.scope = "generation";
            }
          }
          for (const builtin of BUILTIN_PRESETS) {
            if (!parsed.presets.some((p) => p.id === builtin.id)) {
              parsed.presets.push(structuredClone(builtin));
            }
          }
        }
        this.#doc = parsed;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          this.#doc = {
            schemaVersion: EXPERIMENT_SCHEMA_VERSION,
            experiments: [],
            runs: [],
            presets: structuredClone(BUILTIN_PRESETS),
            patternSpaceFits: [],
          };
        } else {
          throw new Error(
            `Cannot load experiment store at ${this.#file}: ${(err as Error).message}. ` +
              "Refusing to silently discard recorded experiments.",
          );
        }
      }
      return this.#doc;
    })();
    return this.#loadPromise;
  }

  async #save(): Promise<void> {
    const doc = await this.#load();
    const snapshot = JSON.stringify(doc, null, 2);
    this.#saveChain = this.#saveChain.then(async () => {
      await mkdir(dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.tmp-${process.pid}`;
      await writeFile(tmp, snapshot, "utf8");
      await rename(tmp, this.#file);
    });
    return this.#saveChain;
  }

  async listExperiments(): Promise<Experiment[]> {
    return [...(await this.#load()).experiments];
  }

  async getExperiment(id: string): Promise<Experiment | undefined> {
    return (await this.#load()).experiments.find((e) => e.id === id);
  }

  async createExperiment(input: {
    title: string;
    frozenInput: FrozenInput;
    baselineSettings: GenerationSettings;
    variedVariables?: string[];
  }): Promise<Experiment> {
    const doc = await this.#load();
    const experiment: Experiment = {
      schemaVersion: EXPERIMENT_SCHEMA_VERSION,
      id: randomUUID(),
      title: input.title,
      createdAt: new Date().toISOString(),
      input: input.frozenInput,
      baselineSettings: input.baselineSettings,
      variedVariables: input.variedVariables ?? [],
      runIds: [],
    };
    doc.experiments.push(experiment);
    await this.#save();
    return structuredClone(experiment);
  }

  async listRuns(experimentId?: string): Promise<ExperimentRun[]> {
    const runs = (await this.#load()).runs;
    return runs
      .filter((r) => !experimentId || r.experimentId === experimentId)
      .map((r) => structuredClone(r));
  }

  async getRun(id: string): Promise<ExperimentRun | undefined> {
    const run = (await this.#load()).runs.find((r) => r.id === id);
    return run ? structuredClone(run) : undefined;
  }

  async addRun(run: ExperimentRun): Promise<void> {
    const doc = await this.#load();
    doc.runs.push(run);
    const exp = doc.experiments.find((e) => e.id === run.experimentId);
    if (exp && !exp.runIds.includes(run.id)) exp.runIds.push(run.id);
    await this.#save();
  }

  async updateRun(run: ExperimentRun): Promise<void> {
    const doc = await this.#load();
    const idx = doc.runs.findIndex((r) => r.id === run.id);
    if (idx < 0) throw new Error(`Unknown run ${run.id}`);
    doc.runs[idx] = run;
    await this.#save();
  }

  async deleteRun(id: string): Promise<boolean> {
    const doc = await this.#load();
    const idx = doc.runs.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    const [removed] = doc.runs.splice(idx, 1);
    const exp = doc.experiments.find((e) => e.id === removed.experimentId);
    if (exp) exp.runIds = exp.runIds.filter((r) => r !== id);
    await this.#save();
    return true;
  }

  async deleteExperiment(id: string): Promise<boolean> {
    const doc = await this.#load();
    const idx = doc.experiments.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    doc.experiments.splice(idx, 1);
    doc.runs = doc.runs.filter((r) => r.experimentId !== id);
    doc.patternSpaceFits = doc.patternSpaceFits.filter((f) => f.experimentId !== id);
    await this.#save();
    return true;
  }

  async getPatternSpaceFit(experimentId: string): Promise<PatternSpaceFit | undefined> {
    const fit = (await this.#load()).patternSpaceFits.find((f) => f.experimentId === experimentId);
    return fit ? structuredClone(fit) : undefined;
  }

  /** Replaces the experiment's previous fit: one space per experiment, bounded growth. */
  async savePatternSpaceFit(fit: PatternSpaceFit): Promise<void> {
    const doc = await this.#load();
    doc.patternSpaceFits = doc.patternSpaceFits.filter((f) => f.experimentId !== fit.experimentId);
    doc.patternSpaceFits.push(structuredClone(fit));
    await this.#save();
  }

  /**
   * Marks runs still "running" from a previous process as failed. Jobs live in
   * memory only, so after a restart no run can actually be running; leaving it
   * "running" forever would misreport an interrupted run as in progress.
   * Returns the number of reconciled runs.
   */
  async reconcileInterruptedRuns(): Promise<number> {
    const doc = await this.#load();
    const interrupted = doc.runs.filter((r) => r.status === "running");
    if (interrupted.length === 0) return 0;
    const now = new Date().toISOString();
    for (const run of interrupted) {
      run.status = "failed";
      run.cancelledVia = "companion-restart";
      run.error =
        "interrupted: the companion restarted while this run was in progress; no result was recorded";
      run.completedAt = now;
    }
    await this.#save();
    return interrupted.length;
  }

  async listPresets(): Promise<SettingsPreset[]> {
    const presets = (await this.#load()).presets;
    return presets.map((p) => structuredClone(p));
  }

  async createPreset(
    name: string,
    settings: GenerationSettings,
    scope: PresetScope = "generation",
  ): Promise<SettingsPreset> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Preset name must not be empty");
    const doc = await this.#load();
    if (doc.presets.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Preset name "${trimmed}" already exists`);
    }
    const preset: SettingsPreset = {
      id: randomUUID(),
      name: trimmed,
      settings: { ...settings },
      scope,
      builtin: false,
      createdAt: new Date().toISOString(),
    };
    doc.presets.push(preset);
    await this.#save();
    return structuredClone(preset);
  }

  async updatePreset(id: string, settings: GenerationSettings): Promise<SettingsPreset | undefined> {
    const doc = await this.#load();
    const preset = doc.presets.find((p) => p.id === id);
    if (!preset) return undefined;
    if (preset.builtin) {
      throw new Error("Built-in preset cannot be modified — save a copy under your own name instead");
    }
    preset.settings = { ...settings };
    await this.#save();
    return structuredClone(preset);
  }

  async deletePreset(id: string): Promise<boolean> {
    const doc = await this.#load();
    const idx = doc.presets.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    if (doc.presets[idx].builtin) {
      throw new Error("Built-in preset cannot be deleted");
    }
    doc.presets.splice(idx, 1);
    await this.#save();
    return true;
  }

  async exportExperiment(id: string): Promise<ExperimentExport | undefined> {
    const doc = await this.#load();
    const experiment = doc.experiments.find((e) => e.id === id);
    if (!experiment) return undefined;
    return {
      schemaVersion: EXPERIMENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      experiment: structuredClone(experiment),
      runs: doc.runs.filter((r) => r.experimentId === id).map((r) => structuredClone(r)),
    };
  }
}

export { randomUUID as newId };
