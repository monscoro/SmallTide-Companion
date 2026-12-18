import type { EngineCapabilities } from "../contracts/engine.js";
import { el } from "./state.js";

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
