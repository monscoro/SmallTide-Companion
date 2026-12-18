import { streamChat } from "./api.js";
import {
  collectSettings,
  el,
  setStatus,
  type CompanionState,
  type UiChatMessage,
} from "./state.js";

export interface ChatCallbacks {
  onRunsChanged: () => void;
}

export function initChat(state: CompanionState, callbacks: ChatCallbacks): void {
  const messagesEl = el("messages");
  const promptEl = el<HTMLTextAreaElement>("prompt-input");
  const sendBtn = el<HTMLButtonElement>("send-btn");
  const stopBtn = el<HTMLButtonElement>("stop-btn");
  let abort: AbortController | undefined;

  function renderMessage(m: UiChatMessage): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.className = `msg ${m.role}`;
    const role = document.createElement("div");
    role.className = "role";
    role.textContent = m.role;
    const body = document.createElement("div");
    body.textContent = m.content;
    wrap.append(role, body);
    if (m.reasoning) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "emitted reasoning text (not hidden states)";
      const reasoningBody = document.createElement("div");
      reasoningBody.textContent = m.reasoning;
      details.append(summary, reasoningBody);
      wrap.append(details);
    }
    messagesEl.append(wrap);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return wrap;
  }

  async function send(): Promise<void> {
    const text = promptEl.value.trim();
    if (!text || abort) return;
    const userMsg: UiChatMessage = { role: "user", content: text, reasoning: "" };
    state.messages.push(userMsg);
    renderMessage(userMsg);
    promptEl.value = "";

    const assistant: UiChatMessage = { role: "assistant", content: "", reasoning: "" };
    state.messages.push(assistant);
    const assistantEl = renderMessage(assistant);
    const assistantBody = assistantEl.querySelector("div:last-of-type") as HTMLDivElement;

    const record = el<HTMLInputElement>("record-toggle").checked;
    const systemPrompt = el<HTMLTextAreaElement>("system-prompt").value.trim();
    const history = [
      ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
      ...state.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content })),
    ];

    abort = new AbortController();
    sendBtn.disabled = true;
    stopBtn.disabled = false;
    setStatus(record ? "recording run…" : "generating…");
    promptEl.focus();

    try {
      await streamChat(
        {
          messages: history,
          settings: collectSettings(),
          ...(record && state.selectedExperimentId
            ? { experimentId: state.selectedExperimentId, runLabel: "chat" }
            : {}),
        },
        {
          signal: abort.signal,
          onEvent: (event) => {
            const type = String(event.type ?? "");
            if (type === "content") {
              assistant.content += String(event.text ?? "");
              assistantBody.textContent = assistant.content;
              messagesEl.scrollTop = messagesEl.scrollHeight;
            } else if (type === "reasoning") {
              assistant.reasoning += String(event.text ?? "");
              // Re-render reasoning block in place.
              assistantEl.querySelectorAll("details").forEach((d) => d.remove());
              if (assistant.reasoning) {
                const details = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = "emitted reasoning text (not hidden states)";
                const rb = document.createElement("div");
                rb.textContent = assistant.reasoning;
                details.append(summary, rb);
                assistantEl.append(details);
              }
            } else if (type === "done") {
              setStatus(`done (${String(event.finishReason ?? "—")})`);
            } else if (type === "error") {
              setStatus(`error: ${String(event.message ?? "")}`);
            } else if (type === "run-created") {
              setStatus(`run ${String(event.runId)} recording…`);
              state.events.emit("run.started", event);
            } else if (type === "run-completed") {
              setStatus(
                `run ${String(event.runId)} ${String(event.status)} · telemetry: ${String(event.telemetryQuality)} · correlation: ${String(event.correlation)}`,
              );
              state.events.emit("run.completed", event);
              callbacks.onRunsChanged();
            }
          },
        },
      );
    } catch (err) {
      const aborted = abort.signal.aborted;
      setStatus(aborted ? "stopped by user (client abort propagated upstream)" : `error: ${(err as Error).message}`);
    } finally {
      abort = undefined;
      sendBtn.disabled = false;
      stopBtn.disabled = true;
    }
  }

  sendBtn.addEventListener("click", () => void send());
  stopBtn.addEventListener("click", () => abort?.abort());
  promptEl.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "Enter") void send();
  });
}
