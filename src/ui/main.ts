import "./style.css";
import { api } from "./api.js";
import { initChat } from "./chat.js";
import { applyCapabilities, initGenerationPresets, renderControls } from "./controls.js";
import { initExperiments } from "./experiments.js";
import { initExpertMap } from "./expertmap.js";
import { CompanionState, el, escapeHtml } from "./state.js";
import type { EngineCapabilities, EngineIdentity } from "../contracts/engine.js";

const appState = new CompanionState();

function setConnection(stateText: "ok" | "bad" | "unknown", text: string): void {
  const dot = el("conn-dot");
  dot.className = `dot dot-${stateText}`;
  el("conn-text").textContent = text;
  appState.events.emit("connection.changed", { state: stateText, text });
}

function renderCapabilities(payload: Record<string, unknown>): void {
  const identity = payload.identity as EngineIdentity | undefined;
  const capabilities = payload.capabilities as EngineCapabilities | undefined;
  const models = Array.isArray(payload.models) ? (payload.models as Array<{ id: string }>) : [];
  appState.identity = identity;
  appState.capabilities = capabilities;
  applyCapabilities(capabilities);

  const profile = identity?.profile ?? "unknown";
  const modelText = models.map((m) => m.id).join(", ") || identity?.servedModel || "—";
  const unreachable = (identity as unknown as AnyRecord | undefined)?.unreachable;
  el("capabilities-summary").innerHTML =
    `profile: <strong>${escapeHtml(profile)}</strong> · model: <strong>${escapeHtml(modelText)}</strong>` +
    (identity?.simulated ? ` · <strong>SIMULATED</strong>` : "") +
    (unreachable ? ` · <strong>upstream unreachable</strong> (capabilities below are for the last detected/unknown profile)` : "") +
    (capabilities?.defaults ? `<br>source-verified defaults: ${escapeHtml(JSON.stringify(capabilities.defaults))}` : "");

  const table = el<HTMLTableElement>("capabilities-table");
  table.replaceChildren();
  if (!capabilities) {
    const row = table.insertRow();
    row.insertCell().textContent = "No capability data (upstream unreachable?).";
    return;
  }
  const head = table.createTHead().insertRow();
  for (const title of ["Capability", "State", "Scope", "Note (evidence)"]) {
    const th = document.createElement("th");
    th.textContent = title;
    head.append(th);
  }
  const body = table.createTBody();
  for (const [id, cap] of Object.entries(capabilities.capabilities)) {
    const row = body.insertRow();
    for (const text of [id, cap.state, cap.scope ?? "—", cap.note ?? ""]) {
      const cell = row.insertCell();
      cell.textContent = text;
    }
  }
}

type AnyRecord = Record<string, unknown>;

let connectionRefreshInFlight = false;
/** Background re-check: an upstream that crashed must turn the header red without a manual Refresh. */
async function refreshConnectionSafely(): Promise<void> {
  if (connectionRefreshInFlight) return; // a dead upstream makes /api/health wait ~2.5 s
  connectionRefreshInFlight = true;
  try {
    await refreshConnection();
  } finally {
    connectionRefreshInFlight = false;
  }
}

async function refreshConnection(): Promise<void> {
  try {
    const health = await api.health();
    const identity = health.identity as AnyRecord | undefined;
    appState.mock = Boolean(health.mock);
    appState.webToolsEnabled = Boolean(health.webTools);
    el("webtools-label").hidden = !appState.webToolsEnabled;
    el("webtools-info").hidden = !appState.webToolsEnabled;
    el("mock-badge").hidden = !appState.mock;
    const upstreamInput = el<HTMLInputElement>("upstream-url");
    if (!upstreamInput.value && typeof health.upstreamUrl === "string" && !appState.mock) {
      upstreamInput.value =
        localStorage.getItem("smalltide-companion.upstream") ?? health.upstreamUrl;
    }
    if (appState.mock) {
      setConnection("ok", "mock engine (simulated)");
    } else if (identity?.unreachable) {
      setConnection("bad", "upstream unreachable — is SmallTide serving?");
    } else {
      setConnection("ok", `connected · ${String(identity?.servedModel ?? identity?.profile ?? "smalltide")}`);
    }
  } catch (err) {
    setConnection("bad", `companion API unreachable: ${(err as Error).message}`);
    return;
  }
  try {
    renderCapabilities(await api.capabilities());
  } catch (err) {
    el("capabilities-summary").textContent = `capability discovery failed: ${(err as Error).message}`;
  }
  try {
    const runtime = await api.runtime();
    el("runtime-state").textContent = `runtime state: ${JSON.stringify(runtime).slice(0, 300)}`;
  } catch {
    el("runtime-state").textContent = "runtime state: unsupported by this engine profile (see capabilities).";
  }
}

function initCapabilitiesToggle(): void {
  const body = el("capabilities-body");
  const btn = el<HTMLButtonElement>("capabilities-toggle");
  const apply = (open: boolean) => {
    body.hidden = !open;
    btn.textContent = open ? "▾" : "▸";
    btn.setAttribute("aria-expanded", String(open));
    btn.title = open ? "Collapse capabilities" : "Expand capabilities";
    localStorage.setItem("stc.capabilitiesOpen", String(open));
  };
  apply(localStorage.getItem("stc.capabilitiesOpen") !== "false");
  btn.addEventListener("click", () => apply(body.hidden));
}

function init(): void {
  renderControls();
  initGenerationPresets(appState);
  initCapabilitiesToggle();
  const experiments = initExperiments(appState);
  initChat(appState, { onRunsChanged: () => void experiments.refreshExperiments() });
  initExpertMap(appState);

  const upstreamInput = el<HTMLInputElement>("upstream-url");
  const stored = localStorage.getItem("smalltide-companion.upstream");
  if (stored) upstreamInput.value = stored;

  el<HTMLButtonElement>("connect-btn").addEventListener("click", async () => {
    const url = upstreamInput.value.trim();
    if (!url) return;
    try {
      await api.setUpstream(url);
      localStorage.setItem("smalltide-companion.upstream", url);
      setConnection("unknown", "connecting…");
    } catch (err) {
      setConnection("bad", `config rejected: ${(err as Error).message}`);
      return;
    }
    await refreshConnection();
  });
  el<HTMLButtonElement>("refresh-btn").addEventListener("click", () => void refreshConnection());

  void refreshConnection();
  setInterval(() => void refreshConnectionSafely(), 10_000);
}

init();
