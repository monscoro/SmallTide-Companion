/**
 * Run recorder (Startup §§10–11): executes one generation through the engine
 * adapter while the backend telemetry collector runs independently, then
 * persists the complete run record. Raw telemetry and normalized telemetry
 * are both kept; derived analysis always traces back to this record.
 */

import { randomUUID } from "node:crypto";
import type { EngineAdapter } from "../adapters/engine-adapter.js";
import type {
  EngineCapabilities,
  GenerationEvent,
  GenerationSettings,
} from "../contracts/engine.js";
import {
  EXPERIMENT_SCHEMA_VERSION,
  type EffectiveGenerationSettings,
  type Experiment,
  type ExperimentRun,
  type FrozenInput,
} from "../contracts/experiment.js";
import type { TelemetryRecord } from "../contracts/telemetry.js";
import { TelemetryCollector } from "../telemetry/collector.js";
import type { JsonExperimentStore } from "./store.js";

export function buildEffectiveSettings(
  requested: GenerationSettings,
  capabilities: EngineCapabilities,
): EffectiveGenerationSettings {
  const settings: GenerationSettings = { ...requested };
  const provenance: EffectiveGenerationSettings["provenance"] = {};
  (Object.keys(requested) as (keyof GenerationSettings)[]).forEach((key) => {
    provenance[key] = "requested";
  });
  for (const [key, value] of Object.entries(capabilities.defaults)) {
    const k = key as keyof GenerationSettings;
    if (settings[k] === undefined && value !== undefined) {
      (settings as Record<string, unknown>)[k] = value;
      provenance[k] = "server-default-source";
    }
  }
  return { settings, provenance, acknowledgedByServer: false };
}

const emptyTelemetry = (note: string): TelemetryRecord => ({
  quality: "unknown",
  correlation: "none",
  correlationNote: note,
  suspectedRestart: false,
  gapsDetected: 0,
  collectionNotes: [note],
  collectedAt: [],
  routes: [],
  events: [],
  rawSnapshots: [],
});

export interface ExecuteRunOptions {
  settings: GenerationSettings;
  label?: string;
  /** Override the experiment's frozen input (prompt-perturbation variants). */
  inputOverride?: FrozenInput;
  signal?: AbortSignal;
  onEvent?: (event: GenerationEvent) => void;
  /** Called as soon as the run record exists (id known, status running). */
  onRunCreated?: (runId: string) => void;
}

export class RunRecorder {
  constructor(
    private readonly adapter: EngineAdapter,
    private readonly store: JsonExperimentStore,
    private readonly pollIntervalMs = 250,
  ) {}

  async execute(experiment: Experiment, options: ExecuteRunOptions): Promise<ExperimentRun> {
    const identity = await this.adapter.getIdentity().catch(() => undefined);
    const capabilities = await this.adapter.getCapabilities().catch(() => undefined);
    const input = options.inputOverride ?? experiment.input;
    const run: ExperimentRun = {
      schemaVersion: EXPERIMENT_SCHEMA_VERSION,
      id: randomUUID(),
      experimentId: experiment.id,
      label: options.label,
      createdAt: new Date().toISOString(),
      engine: identity ?? { kind: "smalltide", profile: "unknown" },
      model: identity?.servedModel,
      input: structuredClone(input),
      requestedSettings: { ...options.settings },
      effectiveSettings: capabilities
        ? buildEffectiveSettings(options.settings, capabilities)
        : undefined,
      output: { content: "", reasoning: "", segments: [], chunkCount: 0, generatedChars: 0 },
      telemetry: emptyTelemetry("collection not started"),
      interventions: [],
      status: "running",
    };
    await this.store.addRun(structuredClone(run));
    options.onRunCreated?.(run.id);

    const collector = new TelemetryCollector(this.adapter, {
      intervalMs: this.pollIntervalMs,
    });
    let status: ExperimentRun["status"] = "completed";
    let error: string | undefined;
    let cancelledVia: string | undefined;
    let finishReason: string | null | undefined;
    let usage: ExperimentRun["output"]["usage"];
    let firstChunkAt: string | undefined;

    try {
      const { record } = await collector.collect(async () => {
        for await (const event of this.adapter.generate(
          {
            messages: input.messages.map((m) => ({ ...m })),
            settings: options.settings,
          },
          options.signal,
        )) {
          if (firstChunkAt === undefined && (event.type === "content" || event.type === "reasoning")) {
            firstChunkAt = new Date().toISOString();
          }
          options.onEvent?.(event);
          if (event.type === "content" || event.type === "reasoning") {
            if (event.type === "content") run.output.content += event.text;
            else run.output.reasoning += event.text;
            run.output.chunkCount++;
            // Preserve emission order (merged per consecutive kind) so later
            // alignment views don't have to assume reasoning-vs-content order.
            const segments = (run.output.segments ??= []);
            const last = segments[segments.length - 1];
            if (last && last.kind === event.type) last.text += event.text;
            else segments.push({ kind: event.type, text: event.text });
          } else if (event.type === "done") {
            // Upstream sends finish and usage in *separate* terminal chunks
            // plus a final [DONE] marker (which parses to a bare done event).
            // Later null/empty values must never overwrite earlier real ones
            // (found by live Qwen4 verification, 2026-12-18).
            if (event.finishReason != null) finishReason = event.finishReason;
            if (event.usage) usage = { ...(usage ?? {}), ...event.usage };
          } else if (event.type === "error") {
            throw new Error(event.message);
          }
        }
      });
      run.telemetry = record;
    } catch (err) {
      const aborted = options.signal?.aborted;
      status = aborted ? "cancelled" : "failed";
      cancelledVia = aborted ? "client-abort" : "upstream-error";
      error = err instanceof Error ? err.message : String(err);
      // Best effort: still attach whatever telemetry was collected.
      try {
        run.telemetry = collector.buildRecord();
      } catch {
        run.telemetry = emptyTelemetry(`collection failed: ${error}`);
      }
    }

    run.status = status;
    run.error = error;
    run.cancelledVia = cancelledVia;
    run.completedAt = new Date().toISOString();
    run.output.finishReason = finishReason;
    run.output.usage = usage;
    run.output.firstChunkAt = firstChunkAt;
    run.output.generatedChars = run.output.content.length;
    if (capabilities) {
      run.runtimeContext = {
        profile: capabilities.profile,
        simulated: capabilities.simulated ?? identity?.simulated ?? false,
      };
    }
    await this.store.updateRun(structuredClone(run));
    return run;
  }
}
