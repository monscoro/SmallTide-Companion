import type { EngineCapabilities, GenerationSettings } from "../contracts/engine.js";
import { api } from "./api.js";
import { applyPresetSettings, collectSettings, el, type CompanionState } from "./state.js";

interface ControlField {
  inputId: string;
  label: string;
  capabilityId: string;
  step: string;
  placeholder: string;
}

const FIELDS: ControlField[] = [
  { inputId: "set-temperature", label: "Temperature", capabilityId: "param.temperature", step: "0.05", placeholder: "default 0.6" },
  { inputId: "set-thinking-temperature", label: "Thinking temp.", capabilityId: "param.thinkingTemperature", step: "0.05", placeholder: "engine default" },
  { inputId: "set-top-p", label: "Top-P", capabilityId: "param.topP", step: "0.01", placeholder: "default 0.95" },
  { inputId: "set-top-k", label: "Top-K", capabilityId: "param.topK", step: "1", placeholder: "engine default" },
  { inputId: "set-seed", label: "Seed", capabilityId: "param.seed", step: "1", placeholder: "unsupported on some engines" },
  { inputId: "set-max-tokens", label: "Max tokens", capabilityId: "param.maxTokens", step: "1", placeholder: "engine default" },
  { inputId: "set-repetition-penalty", label: "Repetition pen.", capabilityId: "param.repetitionPenalty", step: "0.01", placeholder: "engine default" },
  { inputId: "set-reasoning-budget", label: "Reasoning budget", capabilityId: "param.reasoningBudget", step: "1", placeholder: "Qwen4 only" },
];

export function renderControls(): void {
  const host = el("generation-controls");
  host.replaceChildren();
  for (const field of FIELDS) {
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = field.label;
    const input = document.createElement("input");
    input.id = field.inputId;
    input.type = "number";
    input.step = field.step;
    input.min = "0";
    input.placeholder = field.placeholder;
    const state = document.createElement("span");
    state.id = `${field.inputId}-state`;
    state.className = "hint";
    state.textContent = "capability unknown…";
    label.append(caption, input, state);
    host.append(label);
  }

  // cache_prompt (checkbox; upstream default is true on all flavours)
  {
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = "Cache prompt";
    const input = document.createElement("input");
    input.id = "set-cache-prompt";
    input.type = "checkbox";
    input.checked = true;
    const state = document.createElement("span");
    state.id = "set-cache-prompt-state";
    state.className = "hint";
    state.textContent = "capability unknown…";
    label.append(caption, input, state);
    host.append(label);
  }
  // stop sequences (comma-separated, text)
  {
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = "Stop sequences (comma-separated)";
    const input = document.createElement("input");
    input.id = "set-stop";
    input.type = "text";
    input.placeholder = "e.g. END, ###";
    input.style.width = "180px";
    const state = document.createElement("span");
    state.id = "set-stop-state";
    state.className = "hint";
    state.textContent = "capability unknown…";
    label.append(caption, input, state);
    host.append(label);
  }
}

const EXTRA_FIELDS: ControlField[] = [
  { inputId: "set-cache-prompt", label: "Cache prompt", capabilityId: "param.cachePrompt", step: "", placeholder: "" },
  { inputId: "set-stop", label: "Stop", capabilityId: "param.stop", step: "", placeholder: "" },
];

interface GenPresetShape {
  id: string;
  name: string;
  settings: GenerationSettings;
  scope?: string;
}

/**
 * Generation-scoped preset bar in the Generation Controls panel:
 * select + apply a preset to the controls, or save the current controls
 * as a new generation preset. The bar is collapsible (persisted).
 * (Experiment-scoped presets live in the Experiments sidebar tabs.)
 */
export function initGenerationPresets(_state: CompanionState): void {
  void _state;
  const bar = el("gen-presets-bar");
  const toggle = el<HTMLButtonElement>("gen-presets-toggle");
  const select = el<HTMLSelectElement>("gen-preset-select");
  const status = el("gen-preset-status");
  let presets: GenPresetShape[] = [];

  function applyOpen(open: boolean): void {
    bar.hidden = !open;
    toggle.textContent = open ? "▾ presets" : "▸ presets";
    toggle.setAttribute("aria-expanded", String(open));
    localStorage.setItem("stc.genPresetsOpen", String(open));
  }
  applyOpen(localStorage.getItem("stc.genPresetsOpen") !== "false");
  toggle.setAttribute("aria-expanded", String(!bar.hidden));
  toggle.addEventListener("click", () => applyOpen(bar.hidden));

  async function loadGenPresets(selectId?: string): Promise<void> {
    try {
      const all = (await api.listPresets()) as unknown as GenPresetShape[];
      presets = all.filter((p) => (p.scope ?? "generation") === "generation");
    } catch {
      presets = [];
    }
    const current = selectId ?? select.value;
    select.replaceChildren();
    for (const preset of presets) {
      const opt = document.createElement("option");
      opt.value = preset.id;
      opt.textContent = preset.name;
      select.append(opt);
    }
    if (current && presets.some((p) => p.id === current)) select.value = current;
    el<HTMLButtonElement>("gen-preset-apply").disabled = presets.length === 0;
  }

  el<HTMLButtonElement>("gen-preset-apply").addEventListener("click", () => {
    const preset = presets.find((p) => p.id === select.value);
    if (!preset) return;
    applyPresetSettings(preset.settings);
    status.textContent = `Applied “${preset.name}”.`;
  });

  el<HTMLButtonElement>("gen-preset-save").addEventListener("click", async () => {
    const name = el<HTMLInputElement>("gen-preset-name").value.trim();
    if (!name) {
      status.textContent = "Enter a name to save the current controls as a preset.";
      return;
    }
    try {
      const created = (await api.createPreset(
        name,
        collectSettings() as Record<string, unknown>,
        "generation",
      )) as unknown as GenPresetShape;
      el<HTMLInputElement>("gen-preset-name").value = "";
      await loadGenPresets(created.id);
      status.textContent = `Saved generation preset “${created.name}”.`;
    } catch (err) {
      status.textContent = `save failed: ${(err as Error).message}`;
    }
  });

  void loadGenPresets();
}

/** Disable controls the detected engine profile does not support. */
export function applyCapabilities(capabilities: EngineCapabilities | undefined): void {
  for (const field of [...FIELDS, ...EXTRA_FIELDS]) {
    const input = el<HTMLInputElement>(field.inputId);
    const state = el(`${field.inputId}-state`);
    const cap = capabilities?.capabilities[field.capabilityId];
    if (!cap) {
      input.disabled = false;
      state.textContent = "unknown";
      continue;
    }
    input.disabled = cap.state === "unsupported";
    state.textContent = cap.state;
    state.title = cap.note ?? "";
    if (cap.state === "unsupported") {
      input.value = "";
      input.placeholder = "unsupported on this engine";
    }
  }
}
