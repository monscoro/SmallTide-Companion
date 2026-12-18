/**
 * Experiment controller (Startup §§12–13, Phase 4 / M3).
 *
 * Repeatable, sequential execution of recorded runs: freeze input once, then
 * baseline / repeats / parameter sweeps / prompt variants. Sequential by
 * design — the MVP supports one measured generation at a time through the
 * companion (which does not make the engine exclusive to us; other clients
 * may still be connected, and runs say so via telemetry correlation notes).
 *
 * Every execution creates NEW run records. Replay of a recording is a read
 * operation and never triggers inference (see server API).
 */

import { randomUUID } from "node:crypto";
import type { GenerationSettings } from "../contracts/engine.js";
import type { Experiment, FrozenInput } from "../contracts/experiment.js";
import { RunRecorder } from "./recorder.js";
import type { JsonExperimentStore } from "./store.js";

export type JobKind = "single" | "repeat" | "sweep" | "prompt-variants";
export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface Job {
  id: string;
  kind: JobKind;
  experimentId: string;
  status: JobStatus;
  total: number;
  completed: number;
  runIds: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
  /** Cancel requested via UI/API: takes effect after the current run. */
  cancelRequested?: boolean;
  /** Label of the step currently generating (progress visibility). */
  currentLabel?: string;
  currentRunId?: string;
}

export interface RepeatPlan {
  count: number;
  settings?: GenerationSettings;
  labelPrefix?: string;
}

export interface SweepPlan {
  param: keyof GenerationSettings;
  values: number[];
  trialsPerSetting?: number;
  settings?: GenerationSettings;
}

export interface PromptVariant {
  label: string;
  /** Replace the last user message content entirely. */
  userText?: string;
  /** Append text to the last user message content. */
  appendUserText?: string;
  settings?: GenerationSettings;
}

interface PlannedStep {
  label: string;
  settings: GenerationSettings;
  inputOverride?: FrozenInput;
}

export class ExperimentController {
  readonly #jobs = new Map<string, Job>();
  readonly #recorder: RunRecorder;

  constructor(
    private readonly store: JsonExperimentStore,
    recorder: RunRecorder,
  ) {
    this.#recorder = recorder;
  }

  getJob(id: string): Job | undefined {
    const job = this.#jobs.get(id);
    return job ? structuredClone(job) : undefined;
  }

  listJobs(): Job[] {
    return [...this.#jobs.values()].map((j) => structuredClone(j));
  }

  /** Request cancellation: the current generation finishes, then the job stops. */
  requestCancel(jobId: string): Job | undefined {
    const job = this.#jobs.get(jobId);
    if (!job) return undefined;
    if (job.status === "running") {
      job.cancelRequested = true;
      job.updatedAt = new Date().toISOString();
    }
    return structuredClone(job);
  }

  async #requireExperiment(id: string): Promise<Experiment> {
    const exp = await this.store.getExperiment(id);
    if (!exp) throw new Error(`Unknown experiment ${id}`);
    return exp;
  }

  #startJob(kind: JobKind, experimentId: string, total: number): Job {
    const now = new Date().toISOString();
    const job: Job = {
      id: randomUUID(),
      kind,
      experimentId,
      status: "running",
      total,
      completed: 0,
      runIds: [],
      createdAt: now,
      updatedAt: now,
    };
    this.#jobs.set(job.id, job);
    return job;
  }

  async #executeSteps(
    kind: JobKind,
    experiment: Experiment,
    steps: PlannedStep[],
  ): Promise<Job> {
    const job = this.#startJob(kind, experiment.id, steps.length);
    // Fire-and-forget sequential execution; progress via getJob polling.
    void (async () => {
      try {
        for (const step of steps) {
          if (job.cancelRequested) {
            job.status = "cancelled";
            break;
          }
          job.currentLabel = step.label;
          job.updatedAt = new Date().toISOString();
          const run = await this.#recorder.execute(experiment, {
            settings: step.settings,
            label: step.label,
            inputOverride: step.inputOverride,
            onRunCreated: (runId) => {
              job.currentRunId = runId;
              job.updatedAt = new Date().toISOString();
            },
          });
          job.runIds.push(run.id);
          job.currentRunId = undefined;
          job.updatedAt = new Date().toISOString();
          // The recorder records a failed run and returns it instead of
          // throwing. Counting it as done and continuing would hammer a dead
          // upstream and report "completed" at the end (seen with a crashed
          // engine) — so stop, and say why.
          if (run.status !== "completed") {
            if (run.status === "cancelled" && job.cancelRequested) {
              job.status = "cancelled";
            } else {
              job.status = "failed";
              job.error = `run "${step.label}" ${run.status}: ${run.error ?? "unknown error"}`;
            }
            break;
          }
          job.completed++;
          job.updatedAt = new Date().toISOString();
        }
        if (job.status === "running") job.status = "completed";
      } catch (err) {
        job.status = "failed";
        job.error = err instanceof Error ? err.message : String(err);
      }
      job.currentLabel = undefined;
      job.currentRunId = undefined;
      job.updatedAt = new Date().toISOString();
    })();
    return structuredClone(job);
  }

  /** One baseline run with the experiment's baseline settings. */
  async runBaseline(experimentId: string): Promise<Job> {
    const exp = await this.#requireExperiment(experimentId);
    return this.#executeSteps("single", exp, [
      {
        label: "baseline",
        settings: { ...exp.baselineSettings },
      },
    ]);
  }

  /** The same frozen input + settings, repeated N times (repeated sampling). */
  async runRepeat(experimentId: string, plan: RepeatPlan): Promise<Job> {
    const exp = await this.#requireExperiment(experimentId);
    const count = Math.max(1, Math.min(25, Math.floor(plan.count) || 1));
    const prefix = plan.labelPrefix ?? "repeat";
    const steps: PlannedStep[] = Array.from({ length: count }, (_, i) => ({
      label: `${prefix}-${i + 1}`,
      settings: { ...(plan.settings ?? exp.baselineSettings) },
    }));
    return this.#executeSteps("repeat", exp, steps);
  }

  /**
   * Parameter sweep: vary one supported numeric parameter over the given
   * values, `trialsPerSetting` repeats each. Values are the caller's; the UI
   * restricts them to the verified profile-supported ranges.
   */
  async runSweep(experimentId: string, plan: SweepPlan): Promise<Job> {
    const exp = await this.#requireExperiment(experimentId);
    if (!Array.isArray(plan.values) || plan.values.length === 0) {
      throw new Error("Sweep requires at least one value");
    }
    if (plan.values.length > 50) {
      throw new Error("Sweep is bounded to 50 values per job (narrow the range or increase the step)");
    }
    if (!plan.values.every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new Error("Sweep values must all be finite numbers");
    }
    const trials = Math.max(1, Math.min(10, Math.floor(plan.trialsPerSetting ?? 1) || 1));
    const steps: PlannedStep[] = [];
    for (const value of plan.values) {
      for (let t = 1; t <= trials; t++) {
        steps.push({
          label: `sweep ${plan.param}=${value} #${t}`,
          settings: {
            ...(plan.settings ?? exp.baselineSettings),
            [plan.param]: value,
          },
        });
      }
    }
    return this.#executeSteps("sweep", exp, steps);
  }

  /** Bounded, user-supplied prompt variants against the frozen input. */
  async runPromptVariants(experimentId: string, variants: PromptVariant[]): Promise<Job> {
    const exp = await this.#requireExperiment(experimentId);
    if (!Array.isArray(variants) || variants.length === 0) {
      throw new Error("At least one prompt variant is required");
    }
    if (variants.length > 25) throw new Error("Prompt variants are bounded to 25 per job");
    const steps: PlannedStep[] = variants.map((variant) => {
      const messages = exp.input.messages.map((m) => ({ ...m }));
      const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === "user");
      if (variant.userText !== undefined || variant.appendUserText !== undefined) {
        if (lastUserIdx < 0) throw new Error("Frozen input has no user message to vary");
        const idx = messages.length - 1 - lastUserIdx;
        if (variant.userText !== undefined) {
          messages[idx] = { ...messages[idx], content: variant.userText };
        } else {
          messages[idx] = {
            ...messages[idx],
            content: `${messages[idx].content}\n${variant.appendUserText ?? ""}`,
          };
        }
      }
      return {
        label: `variant:${variant.label}`,
        settings: { ...(variant.settings ?? exp.baselineSettings) },
        inputOverride: {
          ...structuredClone(exp.input),
          messages,
          frozenAt: new Date().toISOString(),
          contextNote: `Prompt variant "${variant.label}" derived from experiment ${exp.id} frozen input.`,
        },
      };
    });
    return this.#executeSteps("prompt-variants", exp, steps);
  }
}
