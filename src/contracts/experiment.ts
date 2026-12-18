/**
 * Experiment-centric data model (Startup §10).
 *
 * Hierarchy: Workspace → Conversation (implicit in the UI chat) →
 * Experiment → Runs (baseline / variants / repeats).
 * The recorded experiment is the primary data object: exact input, requested
 * vs. effective settings, output events, raw + normalized telemetry,
 * observation gaps and alignment uncertainty are all preserved. Derived
 * analysis must always be traceable back to these records.
 */

import type {
  EngineIdentity,
  GenerationSettings,
  GenerationUsage,
} from "./engine.js";
import type { TelemetryRecord } from "./telemetry.js";

export const EXPERIMENT_SCHEMA_VERSION = 1;

export interface FrozenInput {
  messages: { role: string; content: string; reasoningContent?: string }[];
  /** Free-form frozen context note (e.g. injected date context, if any). */
  contextNote?: string;
  frozenAt: string;
}

export interface EffectiveGenerationSettings {
  settings: GenerationSettings;
  /**
   * Per-field provenance: "requested" | "server-default-source" | "unknown".
   * "server-default-source" means the value comes from the verified upstream
   * profile table, NOT from a runtime acknowledgement.
   */
  provenance: Partial<Record<keyof GenerationSettings, string>>;
  acknowledgedByServer: boolean;
}

export type RunStatus = "running" | "completed" | "failed" | "cancelled";

/** Reserved for future intervention capabilities; empty in the MVP. */
export interface InterventionRecord {
  kind: string;
  at: string;
  detail?: unknown;
}

export interface OutputSegment {
  kind: "content" | "reasoning";
  text: string;
}

export interface ExperimentRun {
  schemaVersion: number;
  id: string;
  experimentId: string;
  /** e.g. "baseline", "repeat-2", "sweep temp=0.9 #1", "variant:no-comma" */
  label?: string;
  createdAt: string;
  completedAt?: string;
  engine: EngineIdentity;
  model?: string;
  input: FrozenInput;
  requestedSettings: GenerationSettings;
  effectiveSettings?: EffectiveGenerationSettings;
  runtimeContext?: Record<string, unknown>;
  output: {
    content: string;
    reasoning: string;
    /**
     * Ordered emitted segments (consecutive same-kind chunks merged).
     * Preserves reasoning/content interleaving for alignment views.
     * Absent on runs recorded before this field existed — consumers must
     * fall back to an explicitly-labelled assumed order.
     */
    segments?: OutputSegment[];
    finishReason?: string | null;
    usage?: GenerationUsage;
    /** Number of streamed chunks observed by the companion. */
    chunkCount: number;
    firstChunkAt?: string;
    generatedChars: number;
  };
  telemetry: TelemetryRecord;
  interventions: InterventionRecord[];
  status: RunStatus;
  error?: string;
  /** "client-abort" | "server-error" | "upstream-error" — kept distinct. */
  cancelledVia?: string;
}

export interface Experiment {
  schemaVersion: number;
  id: string;
  title: string;
  createdAt: string;
  input: FrozenInput;
  baselineSettings: GenerationSettings;
  /** Variables intentionally varied between runs of this experiment. */
  variedVariables: string[];
  runIds: string[];
}

/**
 * A named, reusable generation-settings preset.
 * Scope decides where "Apply" takes effect:
 *  - "generation": loads into the Generation controls (chat settings).
 *  - "experiment": becomes the experiment baseline default (used when
 *    freezing new experiments and as job settings), independent of later
 *    chat-control tweaks.
 */
export type PresetScope = "generation" | "experiment";

export interface SettingsPreset {
  id: string;
  name: string;
  settings: GenerationSettings;
  scope: PresetScope;
  /** Built-in presets ship with the app and cannot be overwritten/deleted. */
  builtin: boolean;
  createdAt: string;
}

export interface ExperimentExport {
  schemaVersion: number;
  exportedAt: string;
  experiment: Experiment;
  runs: ExperimentRun[];
}

export interface WorkspaceSelection {
  experimentId?: string;
  runId?: string;
  comparisonRunId?: string;
  tokenPosition?: number;
  telemetrySequence?: number;
  layerId?: number;
  expertId?: number;
  timelinePosition?: number;
}
