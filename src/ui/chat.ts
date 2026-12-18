import { api, streamChat } from "./api.js";
import {
  collectSettings,
  el,
  setStatus,
  type CompanionState,
  type UiChatMessage,
} from "./state.js";
import type { ToolDefinition } from "../contracts/engine.js";

export interface ChatCallbacks {
  onRunsChanged: () => void;
}

interface HistMsg {
  role: string;
  content: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  toolCallId?: string;
}

const MAX_TOOL_ROUNDS = 5;

export function initChat(state: CompanionState, callbacks: ChatCallbacks): void {
  const messagesEl = el("messages");
  const promptEl = el<HTMLTextAreaElement>("prompt-input");
  const sendBtn = el<HTMLButtonElement>("send-btn");
  const stopBtn = el<HTMLButtonElement>("stop-btn");
  let abort: AbortController | undefined;

  // Per-tool selection (web_search + web_fetch default on,
  // research_request default off — usually search+fetch suffice).
  const webToggleEl = el<HTMLInputElement>("webtools-toggle");
  const toolsRow = el("webtools-tools-row");
  const toolChecks: Record<string, HTMLInputElement> = {
    web_search: el<HTMLInputElement>("tool-web_search"),
    web_fetch: el<HTMLInputElement>("tool-web_fetch"),
    research_request: el<HTMLInputElement>("tool-research_request"),
  };
  for (const [name, input] of Object.entries(toolChecks)) {
    const stored = localStorage.getItem(`stc.tool.${name}`);
    if (stored !== null) input.checked = stored === "true";
    input.addEventListener("change", () => {
      localStorage.setItem(`stc.tool.${name}`, String(input.checked));
    });
  }
  webToggleEl.addEventListener("change", () => {
    toolsRow.hidden = !webToggleEl.checked;
  });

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
    state.events.emit("chat.updated", {});

    const assistant: UiChatMessage = { role: "assistant", content: "", reasoning: "" };
    state.messages.push(assistant);
    const assistantEl = renderMessage(assistant);
    const assistantBody = assistantEl.querySelector("div:last-of-type") as HTMLDivElement;

    const drawReasoning = (reasoningText: string) => {
      assistantEl.querySelectorAll("details.reasoning-block").forEach((d) => d.remove());
      if (!reasoningText) return;
      const details = document.createElement("details");
      details.className = "reasoning-block";
      const summary = document.createElement("summary");
      summary.textContent = "emitted reasoning text (not hidden states)";
      const rb = document.createElement("div");
      rb.textContent = reasoningText;
      details.append(summary, rb);
      assistantEl.append(details);
    };
    const ensureToolLog = (): HTMLDivElement => {
      let log = assistantEl.querySelector<HTMLDivElement>("div.tool-log");
      if (!log) {
        const details = document.createElement("details");
        details.className = "tool-log-block";
        const summary = document.createElement("summary");
        summary.textContent = "web research tool activity (live external data — not recorded)";
        log = document.createElement("div");
        log.className = "tool-log";
        details.append(summary, log);
        assistantEl.append(details);
      }
      return log;
    };
    const logTool = (line: string) => {
      const div = document.createElement("div");
      div.textContent = line;
      ensureToolLog().append(div);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };

    const webLabel = el("webtools-label");
    let toolsOn = state.webToolsEnabled && !webLabel.hidden && webToggleEl.checked;
    let toolDefs: ToolDefinition[] = [];
    let toolNote = "";
    if (toolsOn) {
      try {
        const info = await api.getTools();
        const allDefs = (info.tools as ToolDefinition[] | undefined) ?? [];
        const selected = Object.entries(toolChecks)
          .filter(([, input]) => input.checked)
          .map(([name]) => name);
        toolDefs = allDefs.filter((d) => selected.includes(d.function.name));
      } catch {
        toolDefs = [];
      }
      if (toolDefs.length === 0) {
        toolsOn = false;
        toolNote = "no individual tools selected / server tools disabled — sending without tools";
      }
    }

    const recordRequested = el<HTMLInputElement>("record-toggle").checked;
    // Live tool results are external, changing data — they cannot be frozen
    // into a reproducible recorded run in this slice, so recording is off
    // whenever tools are on (stated in the status line, never silently).
    const record = recordRequested && Boolean(state.selectedExperimentId) && !toolsOn;
    if (toolsOn && recordRequested) {
      setStatus("Web research tools on: recording disabled for this exchange (tool results are live external data, not frozen).");
    }

    const systemPrompt = el<HTMLTextAreaElement>("system-prompt").value.trim();
    const history: HistMsg[] = [
      ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
      ...state.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content })),
    ];

    abort = new AbortController();
    const signal = abort.signal;
    sendBtn.disabled = true;
    stopBtn.disabled = false;
    if (!toolsOn) setStatus((record ? "recording run…" : "generating…") + (toolNote ? ` (${toolNote})` : ""));
    promptEl.focus();

    let finalContent = "";
    let finalReasoning = "";
    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        let roundContent = "";
        let roundReasoning = "";
        let roundError = "";
        const frags = new Map<number, { id: string; name: string; arguments: string }>();
        if (toolsOn) setStatus(`generating (tool round ${round + 1})…`);

        await streamChat(
          {
            messages: history,
            settings: collectSettings(),
            ...(toolsOn && toolDefs.length > 0 ? { tools: toolDefs } : {}),
            ...(record ? { experimentId: state.selectedExperimentId, runLabel: "chat" } : {}),
          },
          {
            signal,
            onEvent: (event) => {
              const type = String(event.type ?? "");
              if (type === "content") {
                roundContent += String(event.text ?? "");
                assistantBody.textContent = roundContent;
                messagesEl.scrollTop = messagesEl.scrollHeight;
              } else if (type === "reasoning") {
                roundReasoning += String(event.text ?? "");
                drawReasoning(finalReasoning + roundReasoning);
              } else if (type === "tool-calls") {
                const calls = (event.calls as Array<Record<string, unknown>>) ?? [];
                for (const frag of calls) {
                  const key = typeof frag.index === "number" ? frag.index : frags.size;
                  const cur = frags.get(key) ?? { id: "", name: "", arguments: "" };
                  if (typeof frag.id === "string") cur.id = frag.id;
                  if (typeof frag.name === "string") cur.name = frag.name;
                  if (typeof frag.arguments === "string") cur.arguments += frag.arguments;
                  frags.set(key, cur);
                }
              } else if (type === "done") {
                if (!toolsOn) setStatus(`done (${String(event.finishReason ?? "—")})`);
              } else if (type === "error") {
                roundError = String(event.message ?? "unknown error");
                setStatus(`error: ${roundError}`);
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

        if (signal.aborted) break;
        const calls = [...frags.values()].filter((c) => c.name !== "");
        finalReasoning += roundReasoning;

        if (!toolsOn || calls.length === 0 || roundError) {
          finalContent = roundContent;
          break;
        }
        if (round === MAX_TOOL_ROUNDS) {
          finalContent = roundContent;
          setStatus(`tool round limit (${MAX_TOOL_ROUNDS}) reached — model still wanted tools; stopping with the last text.`);
          break;
        }

        // Tool round: feed calls + results back as conversation history.
        history.push({
          role: "assistant",
          content: roundContent,
          toolCalls: calls.map((c) => ({ id: c.id || c.name, name: c.name, arguments: c.arguments })),
        });
        assistantBody.textContent = "";
        for (const call of calls) {
          if (signal.aborted) break;
          logTool(`→ ${call.name}(${call.arguments})`);
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.arguments || "{}") as Record<string, unknown>;
          } catch {
            args = {};
          }
          const result = await api
            .executeTool(call.name, args)
            .catch((err) => ({
              ok: false,
              tool: call.name,
              output: "",
              error: (err as Error).message,
            }));
          const resultText = result.ok
            ? result.output
            : `Tool error: ${result.error ?? "unknown error"}`;
          logTool(
            `← ${resultText.slice(0, 400)}${resultText.length > 400 ? "…" : ""} (${resultText.length} chars)`,
          );
          history.push({
            role: "tool",
            content: resultText,
            toolCallId: call.id || call.name,
          });
        }
        if (signal.aborted) break;
      }
    } catch (err) {
      const aborted = signal.aborted;
      setStatus(aborted ? "stopped by user (client abort propagated upstream)" : `error: ${(err as Error).message}`);
    } finally {
      assistant.content = finalContent;
      assistant.reasoning = finalReasoning;
      assistantBody.textContent = finalContent;
      drawReasoning(finalReasoning);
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
