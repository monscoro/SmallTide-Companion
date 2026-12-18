import type {
  EngineCapabilities,
  EngineIdentity,
  GenerationSettings,
} from "../contracts/engine.js";
import { WorkspaceEvents } from "../contracts/events.js";
import type { WorkspaceSelection } from "../contracts/experiment.js";

export interface UiChatMessage {
  role: string;
  content: string;
  reasoning: string;
}

export class CompanionState {
  readonly events = new WorkspaceEvents();
  selection: WorkspaceSelection = {};
  identity?: EngineIdentity;
  capabilities?: EngineCapabilities;
  mock = false;
  messages: UiChatMessage[] = [];
  selectedExperimentId?: string;
  selectedRunId?: string;
  compareRunId?: string;

  select(patch: WorkspaceSelection): void {
    this.selection = { ...this.selection, ...patch };
    if (patch.runId) this.events.emit("run.selected", patch);
    if (patch.comparisonRunId) this.events.emit("comparison.selected", patch);
    if (patch.expertId !== undefined) this.events.emit("expert.selected", patch);
    if (patch.layerId !== undefined) this.events.emit("layer.selected", patch);
    if (patch.tokenPosition !== undefined) this.events.emit("token.selected", patch);
    if (patch.timelinePosition !== undefined) this.events.emit("timeline.positionChanged", patch);
  }
}

export function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

/** Escape for safe interpolation into HTML we build ourselves.
 *  Model output is NEVER rendered as trusted HTML (Startup §19). */
export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function readNumberInput(id: string): number | undefined {
  const input = el<HTMLInputElement>(id);
  const raw = input.value.trim();
  if (raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function collectSettings(): GenerationSettings {
  const settings: GenerationSettings = {};
  const temp = readNumberInput("set-temperature");
  if (temp !== undefined) settings.temperature = temp;
  const thinkTemp = readNumberInput("set-thinking-temperature");
  if (thinkTemp !== undefined) settings.thinkingTemperature = thinkTemp;
  const topP = readNumberInput("set-top-p");
  if (topP !== undefined) settings.topP = topP;
  const topK = readNumberInput("set-top-k");
  if (topK !== undefined) settings.topK = topK;
  const seed = readNumberInput("set-seed");
  if (seed !== undefined) settings.seed = seed;
  const maxTokens = readNumberInput("set-max-tokens");
  if (maxTokens !== undefined) settings.maxTokens = Math.floor(maxTokens);
  const repPen = readNumberInput("set-repetition-penalty");
  if (repPen !== undefined) settings.repetitionPenalty = repPen;
  return settings;
}

export function setStatus(text: string): void {
  el("chat-status").textContent = text;
}
