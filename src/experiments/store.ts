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
} from "../contracts/experiment.js";
import type { GenerationSettings } from "../contracts/engine.js";

interface StoreDocument {
  schemaVersion: number;
  experiments: Experiment[];
  runs: ExperimentRun[];
}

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
        this.#doc = parsed;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          this.#doc = { schemaVersion: EXPERIMENT_SCHEMA_VERSION, experiments: [], runs: [] };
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
