import { api } from "./api.js";
import {
  applyPresetSettings,
  collectSettings,
  el,
  escapeHtml,
  type CompanionState,
} from "./state.js";
import type { GenerationSettings } from "../contracts/engine.js";
import { buildSweepValues, SWEEP_PARAM_DEFAULTS } from "../experiments/sweep.js";
import { diffWords, type DiffToken } from "../analysis/diff.js";

type AnyRecord = Record<string, unknown>;

interface RunSummary {
  id: string;
  label?: string;
  status: string;
  createdAt: string;
  requestedSettings: AnyRecord;
  contentChars: number;
  finishReason?: string | null;
  telemetryQuality: string;
  correlation: string;
  simulated?: boolean;
  error?: string;
}

interface ExperimentShape {
  id: string;
  title: string;
  createdAt: string;
  variedVariables?: string[];
  runs: RunSummary[];
}

function settingsSummary(s: AnyRecord): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(s)) {
    if (v !== undefined) parts.push(`${k}=${v}`);
  }
  return parts.join(" ") || "(defaults)";
}

export function initExperiments(state: CompanionState): { refreshExperiments: () => Promise<void> } {
  const select = el<HTMLSelectElement>("exp-select");
  const jobStatus = el("job-status");
  let experiments: ExperimentShape[] = [];
  const variants: Array<{ label: string; appendUserText: string }> = [];

  function currentExperiment(): ExperimentShape | undefined {
    return experiments.find((e) => e.id === state.selectedExperimentId);
  }

  function syncButtons(): void {
    const has = Boolean(currentExperiment());
    for (const id of ["run-baseline-btn", "run-repeat-btn", "variant-add-btn", "exp-delete-btn"]) {
      el<HTMLButtonElement>(id).disabled = !has;
    }
    el<HTMLButtonElement>("run-variants-btn").disabled = !has || variants.length === 0;
    const exportLink = el<HTMLAnchorElement>("exp-export-link");
    exportLink.hidden = !has;
    if (has) exportLink.href = `/api/experiments/${state.selectedExperimentId}/export`;
    // Sweep button enablement also depends on a valid range (see builder).
    updateSweepPreview();
    el<HTMLButtonElement>("pattern-fit-btn").disabled = !has;
    // Workflow stepper + run-card availability follow the selection.
    renderStepper();
    for (const card of document.querySelectorAll<HTMLElement>(".run-mode")) {
      card.classList.toggle("unavailable", !has);
    }
  }

  // ---- workflow stepper: Compose → Freeze → Run → Inspect ----
  type StepId = "compose" | "freeze" | "run" | "inspect";
  const STEP_ORDER: StepId[] = ["compose", "freeze", "run", "inspect"];

  function renderStepper(): void {
    const draft = el<HTMLTextAreaElement>("prompt-input").value.trim();
    const exp = currentExperiment();
    const runCount = exp?.runs.length ?? 0;
    const done: Record<StepId, boolean> = {
      compose: draft.length > 0 || state.messages.some((m) => m.role === "user"),
      freeze: Boolean(exp),
      run: runCount > 0,
      inspect: runCount >= 2,
    };
    const frontier = STEP_ORDER.findIndex((s) => !done[s]);
    STEP_ORDER.forEach((id, i) => {
      const cls = frontier === -1 || i < frontier ? "done" : i === frontier ? "current" : "pending";
      const btn = el(`step-${id}`);
      btn.classList.toggle("done", cls === "done");
      btn.classList.toggle("current", cls === "current");
      if (cls === "current") btn.setAttribute("aria-current", "step");
      else btn.removeAttribute("aria-current");
    });
    const hints: Record<StepId, string> = {
      compose: "type a prompt in the chat (sending is optional)",
      freeze: "title the chat and freeze it into an experiment",
      run: "experiment frozen — start with Baseline, then Repeat / Sweep / Variants",
      inspect: `${runCount} run${runCount === 1 ? "" : "s"} recorded — replay one, or pick two to compare`,
    };
    el("step-next-hint").textContent =
      frontier === -1
        ? "✓ workflow complete — compare runs or start new runs any time"
        : `Next: ${hints[STEP_ORDER[frontier]]}`;
  }

  for (const id of STEP_ORDER) {
    el(`step-${id}`).addEventListener("click", () => {
      const target = el<HTMLElement>(`step-${id}`).dataset.target ?? "";
      document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  // ---- inspect tabs: Runs / Replay / Compare / Pattern space ----
  type InspectTab = "runs" | "replay" | "compare" | "pattern";
  const INSPECT_TABS: InspectTab[] = ["runs", "replay", "compare", "pattern"];
  function switchInspect(tab: InspectTab): void {
    for (const t of INSPECT_TABS) {
      el(`inspect-tab-${t}`).classList.toggle("active", t === tab);
      el(`inspect-pane-${t}`).hidden = t !== tab;
    }
    if (tab === "pattern") void loadPatternSpace();
  }
  for (const t of INSPECT_TABS) {
    el(`inspect-tab-${t}`).addEventListener("click", () => switchInspect(t));
  }

  // ---- run mode cards: click a card head to open its options (one at a time) ----
  const runModeCards = [...document.querySelectorAll<HTMLElement>(".run-mode")];
  for (const card of runModeCards) {
    const toggle = card.querySelector<HTMLButtonElement>(".run-mode-toggle");
    const body = card.querySelector<HTMLElement>(".run-mode-body");
    if (!toggle || !body) continue;
    toggle.addEventListener("click", () => {
      const willOpen = body.hidden;
      for (const other of runModeCards) {
        other.querySelector<HTMLElement>(".run-mode-body")?.setAttribute("hidden", "");
        other.querySelector<HTMLButtonElement>(".run-mode-toggle")?.setAttribute("aria-expanded", "false");
      }
      if (willOpen) {
        body.removeAttribute("hidden");
        toggle.setAttribute("aria-expanded", "true");
      }
    });
  }

  function renderVariantList(): void {
    el("variant-list").textContent =
      variants.length > 0 ? `variants: ${variants.map((v) => v.label).join(", ")}` : "";
    el("badge-variants").textContent = `${variants.length} run${variants.length === 1 ? "" : "s"}`;
    el<HTMLButtonElement>("run-variants-btn").disabled =
      !currentExperiment() || variants.length === 0;
  }

  function renderRuns(): void {
    const exp = currentExperiment();
    const table = el<HTMLTableElement>("runs-table");
    table.replaceChildren();
    el("inspect-tab-runs").textContent = exp ? `Runs (${exp.runs.length})` : "Runs";
    el("inspect-tab-compare").title =
      exp && exp.runs.length >= 2 ? "Pick two runs — A renders left, B right" : "Needs at least two runs";
    const compareA = el<HTMLSelectElement>("compare-a");
    const compareB = el<HTMLSelectElement>("compare-b");
    compareA.replaceChildren();
    compareB.replaceChildren();
    if (!exp || exp.runs.length === 0) {
      const row = table.insertRow();
      const cell = row.insertCell();
      cell.textContent = exp ? "No runs yet for this experiment." : "No experiment selected.";
      el<HTMLButtonElement>("compare-btn").disabled = true;
      return;
    }
    const head = table.createTHead().insertRow();
    for (const title of ["Label", "Status", "Created", "Settings (requested)", "Chars", "Telemetry quality", "Correlation", ""]) {
      const th = document.createElement("th");
      th.textContent = title;
      head.append(th);
    }
    const body = table.createTBody();
    for (const run of exp.runs) {
      const row = body.insertRow();
      row.className = "selectable";
      row.addEventListener("click", () => void showRunDetail(run.id));
      const cells = [
        run.label ?? "(unlabeled)",
        run.status,
        run.createdAt.replace("T", " ").slice(0, 19),
        settingsSummary(run.requestedSettings),
        String(run.contentChars),
        run.telemetryQuality + (run.simulated ? " (simulated)" : ""),
        run.correlation,
      ];
      for (const text of cells) {
        const cell = row.insertCell();
        cell.textContent = text;
      }
      const actions = row.insertCell();
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "Delete";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        await api.deleteRun(run.id).catch(() => undefined);
        await refreshExperiments();
      });
      actions.append(del);
      for (const [target, enabled] of [[compareA, true], [compareB, true]] as const) {
        const opt = document.createElement("option");
        opt.value = run.id;
        opt.textContent = `${run.label ?? run.id.slice(0, 8)} (${run.status})`;
        target.append(opt);
        void enabled;
      }
    }
    compareB.selectedIndex = compareB.options.length > 1 ? 1 : 0;
    el<HTMLButtonElement>("compare-btn").disabled = exp.runs.length < 2;
  }

  async function showRunDetail(runId: string): Promise<void> {
    state.select({ runId, experimentId: state.selectedExperimentId });
    switchInspect("replay");
    const detail = el("run-detail");
    try {
      const replay = await api.replayRun(runId);
      const run = replay.run as AnyRecord;
      const output = (run.output ?? {}) as AnyRecord;
      const telemetry = (run.telemetry ?? {}) as AnyRecord;
      const notes = Array.isArray(telemetry.collectionNotes) ? telemetry.collectionNotes : [];
      const routes = Array.isArray(telemetry.routes) ? telemetry.routes : [];
      detail.replaceChildren();
      const heading = document.createElement("div");
      heading.innerHTML =
        `<strong>Replay</strong> (recording read — <code>inferenceTriggered: false</code>) · ` +
        `status: ${escapeHtml(String(run.status))} · finish: ${escapeHtml(String(output.finishReason ?? "—"))} · ` +
        `telemetry: ${escapeHtml(String(telemetry.quality))} · correlation: ${escapeHtml(String(telemetry.correlation))} · ` +
        `routes collected: ${routes.length} · gaps: ${escapeHtml(String(telemetry.gapsDetected ?? "?"))}`;
      detail.append(heading);
      if (output.reasoning) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "emitted reasoning text (not hidden states)";
        const pre = document.createElement("pre");
        pre.textContent = String(output.reasoning);
        details.append(summary, pre);
        detail.append(details);
      }
      const content = document.createElement("pre");
      content.textContent = String(output.content ?? "");
      detail.append(content);
      const tele = document.createElement("div");
      tele.className = "hint";
      tele.textContent = `${String(telemetry.correlationNote ?? "")} Notes: ${notes.join(" ")}`;
      detail.append(tele);
      if (run.error) {
        const err = document.createElement("div");
        err.textContent = `error: ${String(run.error)} (${String(run.cancelledVia ?? "")})`;
        detail.append(err);
      }
    } catch (err) {
      detail.textContent = `could not load run: ${(err as Error).message}`;
    }
  }

  async function refreshExperiments(): Promise<void> {
    try {
      experiments = (await api.listExperiments()) as unknown as ExperimentShape[];
    } catch {
      experiments = [];
    }
    const current = state.selectedExperimentId;
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "— no experiment selected —";
    select.append(placeholder);
    for (const exp of experiments) {
      const opt = document.createElement("option");
      opt.value = exp.id;
      opt.textContent = `${exp.title} (${exp.runs.length} run${exp.runs.length === 1 ? "" : "s"})`;
      select.append(opt);
    }
    if (current && experiments.some((e) => e.id === current)) {
      select.value = current;
    } else {
      state.selectedExperimentId = undefined;
      state.select({});
    }
    const selected = currentExperiment();
    el("exp-meta").textContent = selected
      ? `created ${selected.createdAt.replace("T", " ").slice(0, 16)} · ${selected.runs.length} run${selected.runs.length === 1 ? "" : "s"}`
      : "no experiment selected";
    syncButtons();
    renderRuns();
    renderVariantList();
  }

  // Prominent feedback banner (freeze + job lifecycle). role=status in HTML.
  function setExpFeedback(kind: "success" | "error" | "info", text: string): void {
    const banner = el("exp-feedback");
    banner.hidden = false;
    banner.className = `exp-feedback ${kind}`;
    banner.textContent = text;
  }

  let currentJobId: string | undefined;
  const JOB_KIND_LABELS: Record<string, string> = {
    single: "Baseline run",
    repeat: "Repeat runs",
    sweep: "Parameter sweep",
    "prompt-variants": "Prompt variants",
  };

  function renderJobProgress(job: AnyRecord): void {
    const card = el("job-progress");
    card.hidden = false;
    const kindLabel = JOB_KIND_LABELS[String(job.kind)] ?? String(job.kind);
    const status = String(job.status);
    el("job-progress-title").textContent = `${kindLabel} — ${status}${job.cancelRequested ? " (stop requested…)" : ""}`;
    const total = Number(job.total ?? 0);
    const completed = Number(job.completed ?? 0);
    const elapsed = job.createdAt
      ? Math.max(0, Math.round((Date.now() - new Date(String(job.createdAt)).getTime()) / 1000))
      : 0;
    const running = job.currentLabel ? ` · running: ${String(job.currentLabel)}` : "";
    el("job-progress-text").textContent = `${completed}/${total} runs${running} · ${elapsed}s elapsed`;
    const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
    el("job-progress-bar").style.width = `${status === "running" && pct === 0 ? 4 : pct}%`;
    el<HTMLButtonElement>("job-stop-btn").hidden = status !== "running";
    // Chips for finished runs (click → replay detail below).
    const chips = el("job-progress-runs");
    chips.replaceChildren();
    const runIds = (job.runIds as string[] | undefined) ?? [];
    runIds.forEach((runId, i) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "job-chip";
      chip.textContent = `run ${i + 1}: ${runId.slice(0, 8)}…`;
      chip.title = `Show recording of run ${runId}`;
      chip.addEventListener("click", () => void showRunDetail(runId));
      chips.append(chip);
    });
    jobStatus.textContent = `job ${String(job.kind)}: ${status} — ${completed}/${total} runs${running}`;
  }

  el<HTMLButtonElement>("job-stop-btn").addEventListener("click", async () => {
    if (!currentJobId) return;
    await api.cancelJob(currentJobId).catch(() => undefined);
    setExpFeedback("info", "Stop requested — the current generation finishes, then the job stops. No further runs will start.");
  });

  async function pollJob(jobId: string): Promise<void> {
    for (;;) {
      const job = (await api.getJob(jobId).catch(() => undefined)) as AnyRecord | undefined;
      if (!job) {
        jobStatus.textContent = "job state unavailable";
        setExpFeedback("error", "Job state unavailable — the companion server may have restarted.");
        return;
      }
      renderJobProgress(job);
      // Live-insert running/finished rows into the table while polling.
      await refreshExperiments();
      const status = String(job.status);
      if (status === "completed" || status === "failed" || status === "cancelled") {
        const kindLabel = JOB_KIND_LABELS[String(job.kind)] ?? String(job.kind);
        if (status === "completed") {
          setExpFeedback("success", `${kindLabel} finished: ${String(job.completed)}/${String(job.total)} runs recorded. Click a run (or a chip above) to replay/compare.`);
        } else if (status === "cancelled") {
          setExpFeedback("info", `${kindLabel} stopped after the current run: ${String(job.completed)}/${String(job.total)} runs recorded.`);
        } else {
          setExpFeedback("error", `${kindLabel} failed: ${String(job.error ?? "unknown error")} (${String(job.completed)}/${String(job.total)} runs recorded).`);
        }
        state.events.emit("run.completed", { jobId });
        await refreshExperiments();
        return;
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  function startJob(job: AnyRecord): void {
    currentJobId = String(job.id);
    switchInspect("runs"); // watch the runs table fill up live
    const kindLabel = JOB_KIND_LABELS[String(job.kind)] ?? String(job.kind);
    setExpFeedback("info", `${kindLabel} started — ${String(job.total)} run(s) queued. Progress appears here and in the runs table.`);
    jobStatus.textContent = `${kindLabel} started…`;
    void pollJob(currentJobId);
  }

  // ---- settings presets (left sidebar) ----
  interface PresetShape {
    id: string;
    name: string;
    settings: GenerationSettings;
    scope?: "generation" | "experiment";
    builtin: boolean;
  }
  let presets: PresetShape[] = [];
  let selectedPresetId: string | undefined;
  let presetScope: "generation" | "experiment" =
    localStorage.getItem("stc.presetScope") === "experiment" ? "experiment" : "generation";

  const scopeOf = (p: PresetShape): "generation" | "experiment" =>
    p.scope === "experiment" ? "experiment" : "generation";

  // Experiment baseline override (Experiments-tab presets): freeze + jobs
  // use this instead of the live Generation controls until cleared.
  const jobSettings = (): GenerationSettings =>
    state.experimentBaseline?.settings ?? collectSettings();

  function updateExpBaselineInfo(): void {
    const row = el("exp-baseline-row");
    const info = el("exp-baseline-info");
    const active = state.experimentBaseline;
    row.hidden = !active;
    el("run-settings-source").textContent = active
      ? `Repeat / Sweep / Variants use preset “${active.name}”`
      : "Repeat / Sweep / Variants use the Generation controls";
    if (active) {
      info.textContent =
        `Experiment default settings: “${active.name}” — used as freeze baseline and for repeat/sweep/variant jobs, independent of Generation-control tweaks.`;
    }
  }
  try {
    const stored = localStorage.getItem("stc.experimentBaseline");
    if (stored) {
      state.experimentBaseline = JSON.parse(stored) as { name: string; settings: GenerationSettings };
    }
  } catch {
    state.experimentBaseline = undefined;
  }
  updateExpBaselineInfo();
  el<HTMLButtonElement>("exp-baseline-clear").addEventListener("click", () => {
    state.experimentBaseline = undefined;
    localStorage.removeItem("stc.experimentBaseline");
    updateExpBaselineInfo();
    el("preset-status").textContent = "Experiment preset cleared — jobs/freeze use the Generation controls again.";
  });

  function renderPresets(): void {
    const list = el("preset-list");
    list.replaceChildren();
    for (const preset of presets.filter((p) => scopeOf(p) === presetScope)) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.presetId = preset.id;
      if (preset.id === selectedPresetId) btn.className = "selected";
      const name = document.createElement("span");
      name.className = "preset-name";
      name.textContent = preset.name + (preset.builtin ? " · built-in" : "");
      const summary = document.createElement("span");
      summary.className = "preset-summary";
      summary.textContent = settingsSummary(preset.settings as AnyRecord);
      btn.append(name, summary);
      btn.addEventListener("click", () => {
        selectedPresetId = preset.id;
        renderPresets();
      });
      li.append(btn);
      list.append(li);
    }
    const selected = presets.find((p) => p.id === selectedPresetId && scopeOf(p) === presetScope);
    el<HTMLButtonElement>("preset-apply-btn").disabled = !selected;
    el<HTMLButtonElement>("preset-update-btn").disabled = !selected || selected.builtin;
    el<HTMLButtonElement>("preset-delete-btn").disabled = !selected || selected.builtin;
  }

  async function loadPresets(): Promise<void> {
    try {
      presets = (await api.listPresets()) as unknown as PresetShape[];
      if (selectedPresetId && !presets.some((p) => p.id === selectedPresetId)) {
        selectedPresetId = undefined;
      }
    } catch (err) {
      el("preset-status").textContent = `could not load presets: ${(err as Error).message}`;
      presets = [];
    }
    renderPresets();
  }

  // Scope tabs + collapse (state persisted in localStorage).
  function renderPresetTabs(): void {
    el<HTMLButtonElement>("preset-tab-generation").classList.toggle("active", presetScope === "generation");
    el<HTMLButtonElement>("preset-tab-experiment").classList.toggle("active", presetScope === "experiment");
    el("preset-scope-hint").textContent =
      presetScope === "generation"
        ? "Generation presets load into the Generation controls (chat). Built-ins are read-only — modify them via “Save current” under your own name. *Seed is honoured by Qwen4 only."
        : "Experiment presets become the default baseline for freezing new experiments and for repeat/sweep/variant jobs — independent of later Generation-control tweaks. *Seed is honoured by Qwen4 only.";
  }
  function setPresetScope(scope: "generation" | "experiment"): void {
    presetScope = scope;
    localStorage.setItem("stc.presetScope", scope);
    selectedPresetId = undefined;
    renderPresetTabs();
    renderPresets();
  }
  el<HTMLButtonElement>("preset-tab-generation").addEventListener("click", () => setPresetScope("generation"));
  el<HTMLButtonElement>("preset-tab-experiment").addEventListener("click", () => setPresetScope("experiment"));
  renderPresetTabs();

  const presetsBody = el("presets-body");
  const presetsLayout = document.querySelector(".experiments-layout");
  const collapseBtn = el<HTMLButtonElement>("presets-collapse-btn");
  function applyPresetsOpen(open: boolean): void {
    presetsBody.hidden = !open;
    collapseBtn.textContent = open ? "▾" : "▸";
    collapseBtn.setAttribute("aria-expanded", String(open));
    presetsLayout?.classList.toggle("presets-collapsed", !open);
    localStorage.setItem("stc.presetsOpen", String(open));
  }
  applyPresetsOpen(localStorage.getItem("stc.presetsOpen") !== "false");
  collapseBtn.addEventListener("click", () => {
    applyPresetsOpen(presetsBody.hidden);
  });

  el<HTMLButtonElement>("preset-apply-btn").addEventListener("click", () => {
    const preset = presets.find((p) => p.id === selectedPresetId);
    if (!preset) return;
    applyPresetSettings(preset.settings);
    if (presetScope === "experiment") {
      state.experimentBaseline = { name: preset.name, settings: { ...preset.settings } };
      localStorage.setItem("stc.experimentBaseline", JSON.stringify(state.experimentBaseline));
      updateExpBaselineInfo();
      el("preset-status").textContent = `“${preset.name}” is now the experiment default baseline (also loaded into the controls for visibility). Freeze + repeat/sweep/variant jobs will use it until cleared.`;
    } else {
      el("preset-status").textContent = `Applied “${preset.name}” to the Generation controls above. Unsupported fields for the current engine stay disabled at send time.`;
    }
  });
  el<HTMLButtonElement>("preset-save-btn").addEventListener("click", async () => {
    const name = el<HTMLInputElement>("preset-name").value.trim();
    if (!name) {
      el("preset-status").textContent = "Enter a name for the new preset first.";
      return;
    }
    try {
      const created = (await api.createPreset(
        name,
        collectSettings() as AnyRecord,
        presetScope,
      )) as unknown as PresetShape;
      selectedPresetId = created.id;
      await loadPresets();
      el("preset-status").textContent = `Saved ${presetScope} preset “${created.name}”.`;
    } catch (err) {
      el("preset-status").textContent = `save failed: ${(err as Error).message}`;
    }
  });
  el<HTMLButtonElement>("preset-update-btn").addEventListener("click", async () => {
    const preset = presets.find((p) => p.id === selectedPresetId);
    if (!preset || preset.builtin) return;
    try {
      await api.updatePreset(preset.id, collectSettings() as AnyRecord);
      await loadPresets();
      el("preset-status").textContent = `Updated “${preset.name}” from the current Generation controls.`;
    } catch (err) {
      el("preset-status").textContent = `update failed: ${(err as Error).message}`;
    }
  });
  el<HTMLButtonElement>("preset-delete-btn").addEventListener("click", async () => {
    const preset = presets.find((p) => p.id === selectedPresetId);
    if (!preset || preset.builtin) return;
    try {
      await api.deletePreset(preset.id);
      selectedPresetId = undefined;
      await loadPresets();
      el("preset-status").textContent = `Deleted “${preset.name}”.`;
    } catch (err) {
      el("preset-status").textContent = `delete failed: ${(err as Error).message}`;
    }
  });
  void loadPresets();

  el<HTMLButtonElement>("exp-freeze-btn").addEventListener("click", async () => {
    const title = el<HTMLInputElement>("exp-title").value.trim() || "Untitled experiment";
    const systemPrompt = el<HTMLTextAreaElement>("system-prompt").value.trim();
    // Freeze uses the chat history — plus a not-yet-sent draft prompt, so a
    // variance study can start from a clean single prompt without first
    // generating (and freezing-in) an answer.
    const frozenMessages = state.messages.map((m) => ({ role: m.role, content: m.content }));
    const draft = el<HTMLTextAreaElement>("prompt-input").value.trim();
    if (draft) {
      const last = frozenMessages[frozenMessages.length - 1];
      if (!(last && last.role === "user" && last.content === draft)) {
        frozenMessages.push({ role: "user", content: draft });
      }
    }
    if (frozenMessages.length === 0 || !frozenMessages.some((m) => m.role === "user")) {
      const msg =
        "Nothing to freeze yet — type a prompt in the chat box (sending is optional) or send a message first.";
      jobStatus.textContent = msg;
      setExpFeedback("error", msg);
      return;
    }
    const freezeBtn = el<HTMLButtonElement>("exp-freeze-btn");
    freezeBtn.disabled = true;
    const originalLabel = freezeBtn.textContent;
    freezeBtn.textContent = "Freezing…";
    setExpFeedback("info", `Freezing “${title}” (${frozenMessages.length} message(s))…`);
    try {
      const created = await api.createExperiment({
        title,
        systemPrompt,
        messages: frozenMessages,
        settings: jobSettings(),
        variedVariables: [],
      });
      state.selectedExperimentId = String(created.id);
      state.select({ experimentId: state.selectedExperimentId });
      await refreshExperiments();
      const source = state.experimentBaseline
        ? `baseline settings from experiment preset “${state.experimentBaseline.name}”`
        : "baseline settings from the Generation controls";
      const msg =
        `Frozen experiment “${title}” (${frozenMessages.length} message${frozenMessages.length === 1 ? "" : "s"}, ${source}) — input and baseline are now immutable. Next: Run baseline / Repeat / Sweep.`;
      jobStatus.textContent = msg;
      setExpFeedback("success", `✓ ${msg}`);
    } catch (err) {
      const msg = `Freeze failed: ${(err as Error).message}`;
      jobStatus.textContent = msg;
      setExpFeedback("error", msg);
    } finally {
      freezeBtn.disabled = false;
      freezeBtn.textContent = originalLabel;
    }
  });

  select.addEventListener("change", () => {
    state.selectedExperimentId = select.value || undefined;
    state.select({ experimentId: state.selectedExperimentId });
    syncButtons();
    renderRuns();
    renderVariantList();
  });

  const guard = () => state.selectedExperimentId;

  el<HTMLButtonElement>("run-baseline-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    startJob(await api.baseline(id));
  });
  const repeatCountInput = el<HTMLInputElement>("repeat-count");
  const updateRepeatBadge = (): void => {
    const n = Math.max(1, Math.floor(Number(repeatCountInput.value) || 1));
    el("badge-repeat").textContent = `${n} run${n === 1 ? "" : "s"}`;
  };
  repeatCountInput.addEventListener("input", updateRepeatBadge);
  updateRepeatBadge();

  el<HTMLButtonElement>("run-repeat-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    const count = Math.max(1, Number(el<HTMLInputElement>("repeat-count").value) || 1);
    startJob(await api.repeat(id, { count, settings: jobSettings() }));
  });
  // ---- sweep range builder: min/max/step with a live visual preview ----
  let sweepValues: number[] = [];
  function readSweepRange(): { param: string; min: number; max: number; step: number; trials: number; integer: boolean } {
    const param = el<HTMLSelectElement>("sweep-param").value;
    const defaults = SWEEP_PARAM_DEFAULTS[param];
    return {
      param,
      min: Number(el<HTMLInputElement>("sweep-min").value),
      max: Number(el<HTMLInputElement>("sweep-max").value),
      step: Number(el<HTMLInputElement>("sweep-step").value),
      trials: Math.max(1, Math.floor(Number(el<HTMLInputElement>("sweep-trials").value) || 1)),
      integer: Boolean(defaults?.integer),
    };
  }

  function updateSweepPreview(): void {
    const preview = el("sweep-preview");
    const text = el("sweep-preview-text");
    const btn = el<HTMLButtonElement>("run-sweep-btn");
    const { param, min, max, step, trials, integer } = readSweepRange();
    const built = buildSweepValues({ min, max, step, integer });
    if (!built.ok) {
      sweepValues = [];
      preview.replaceChildren();
      text.textContent = built.error;
      text.style.color = "var(--danger)";
      btn.disabled = true;
      el("badge-sweep").textContent = "invalid range";
      return;
    }
    sweepValues = built.values;
    text.style.color = "";
    el("badge-sweep").textContent = `${built.values.length * trials} run${built.values.length * trials === 1 ? "" : "s"}`;
    const shown = built.values.map((v) => (integer ? String(v) : String(Math.round(v * 1000) / 1000)));
    text.textContent =
      `${param}: ${built.values.length} value(s) [${shown.join(", ")}] × ${trials} trial(s) = ${built.values.length * trials} runs` +
      (!currentExperiment() ? " — select/create an experiment to enable Sweep." : "");
    btn.disabled = !currentExperiment();
    preview.replaceChildren();
    const span = max - min;
    built.values.forEach((v, i) => {
      const pct = span > 0 ? ((v - min) / span) * 100 : 50;
      const tick = document.createElement("div");
      tick.className = "tick";
      tick.style.left = `${pct}%`;
      tick.title = `${param} = ${v}`;
      preview.append(tick);
      const showLabel = built.values.length <= 10 || i % Math.ceil(built.values.length / 10) === 0;
      if (showLabel) {
        const label = document.createElement("div");
        label.className = "tick-label";
        label.style.left = `${pct}%`;
        label.textContent = shown[i];
        preview.append(label);
      }
    });
  }

  el<HTMLSelectElement>("sweep-param").addEventListener("change", () => {
    const param = el<HTMLSelectElement>("sweep-param").value;
    const defaults = SWEEP_PARAM_DEFAULTS[param];
    if (defaults) {
      el<HTMLInputElement>("sweep-min").value = String(defaults.min);
      el<HTMLInputElement>("sweep-max").value = String(defaults.max);
      const stepInput = el<HTMLInputElement>("sweep-step");
      stepInput.value = String(defaults.step);
      stepInput.step = String(defaults.step);
    }
    updateSweepPreview();
  });
  for (const id of ["sweep-min", "sweep-max", "sweep-step", "sweep-trials"]) {
    el<HTMLInputElement>(id).addEventListener("input", updateSweepPreview);
  }
  updateSweepPreview();

  el<HTMLButtonElement>("run-sweep-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    const { param, trials } = readSweepRange();
    if (sweepValues.length === 0) {
      setExpFeedback("error", "Sweep range is invalid — fix min/max/step (see preview under the sweep row).");
      return;
    }
    setExpFeedback(
      "info",
      `Sweep ${param} over [${sweepValues.join(", ")}] × ${trials} trial(s) = ${sweepValues.length * trials} runs started — progress below.`,
    );
    startJob(await api.sweep(id, { param, values: sweepValues, trialsPerSetting: trials, settings: jobSettings() }));
  });
  el<HTMLButtonElement>("variant-add-btn").addEventListener("click", () => {
    const append = el<HTMLInputElement>("variant-append").value.trim();
    if (!append) return;
    const label =
      el<HTMLInputElement>("variant-label").value.trim() || `variant-${variants.length + 1}`;
    variants.push({ label, appendUserText: append });
    el<HTMLInputElement>("variant-append").value = "";
    el<HTMLInputElement>("variant-label").value = "";
    renderVariantList();
  });
  el<HTMLButtonElement>("run-variants-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id || variants.length === 0) return;
    const queued = [...variants];
    variants.length = 0;
    renderVariantList();
    startJob(await api.promptVariants(id, queued.map((v) => ({ ...v, settings: jobSettings() }))));
  });
  el<HTMLButtonElement>("exp-delete-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    await api.deleteExperiment(id).catch(() => undefined);
    state.selectedExperimentId = undefined;
    await refreshExperiments();
  });

  el<HTMLButtonElement>("compare-btn").addEventListener("click", async () => {
    const aId = el<HTMLSelectElement>("compare-a").value;
    const bId = el<HTMLSelectElement>("compare-b").value;
    const out = el("compare-result");
    if (!aId || !bId || aId === bId) {
      out.textContent = "Pick two distinct runs to compare.";
      return;
    }
    state.select({ runId: aId, comparisonRunId: bId });
    try {
      const [result, runA, runB] = await Promise.all([
        api.compareRuns(aId, bId),
        api.getRun(aId),
        api.getRun(bId),
      ]);
      const text = (result.text ?? {}) as AnyRecord;
      const routing = (result.routing ?? {}) as AnyRecord;
      const fmt = (v: unknown) =>
        typeof v === "number" ? v.toFixed(3) : v === null || v === undefined ? "—" : String(v);
      out.replaceChildren();
      const metrics = document.createElement("div");
      metrics.innerHTML =
        `edit similarity: <strong>${fmt(text.editSimilarity)}</strong> · token Jaccard: <strong>${fmt(text.tokenJaccard)}</strong> · ` +
        `bigram overlap: <strong>${fmt(text.bigramOverlap)}</strong> · first divergence at char <strong>${fmt(text.firstDivergenceChar)}</strong> ` +
        `(${fmt(text.lengthA)} vs ${fmt(text.lengthB)} chars) · routing overlap (observed): <strong>${fmt(routing.meanLayerJaccard)}</strong>` +
        `<br><span class="hint">${escapeHtml(String(routing.note ?? ""))}</span>`;
      out.append(metrics);

      // Direct left/right comparison: A left, B right, synchronized scroll,
      // optional word-diff highlighting (words outside the common
      // subsequence). Highlight = "not shared", NOT a quality judgment.
      const aText = String((runA.output as AnyRecord)?.content ?? "");
      const bText = String((runB.output as AnyRecord)?.content ?? "");
      const aReasoning = String((runA.output as AnyRecord)?.reasoning ?? "");
      const bReasoning = String((runB.output as AnyRecord)?.reasoning ?? "");
      const controls = document.createElement("div");
      controls.className = "row";
      const syncCb = document.createElement("input");
      syncCb.type = "checkbox";
      syncCb.id = "compare-sync-scroll";
      syncCb.checked = true;
      const syncLbl = document.createElement("label");
      syncLbl.className = "checkbox";
      syncLbl.append(syncCb, document.createTextNode(" sync scroll (left/right)"));
      const diffCb = document.createElement("input");
      diffCb.type = "checkbox";
      diffCb.id = "compare-diff-highlight";
      diffCb.checked = true;
      const diffLbl = document.createElement("label");
      diffLbl.className = "checkbox";
      diffLbl.title = "Highlights words that are not part of the common subsequence between A and B. Presentational only — not a semantic judgment.";
      diffLbl.append(diffCb, document.createTextNode(" highlight word differences"));
      controls.append(syncLbl, diffLbl);
      out.append(controls);

      const makeColumn = (
        side: "A" | "B",
        run: AnyRecord,
        content: string,
        reasoning: string,
        tokens: DiffToken[] | null,
      ): HTMLDivElement => {
        const col = document.createElement("div");
        col.className = "compare-col";
        const head = document.createElement("strong");
        head.textContent = `${side} — ${String(run.label ?? "")} (text only, escaped)`;
        col.append(head);
        if (reasoning) {
          const details = document.createElement("details");
          details.className = "compare-reasoning";
          const summary = document.createElement("summary");
          summary.textContent = "emitted reasoning text (not hidden states)";
          const pre = document.createElement("pre");
          pre.textContent = reasoning;
          details.append(summary, pre);
          col.append(details);
        }
        const body = document.createElement("div");
        body.className = "compare-text";
        body.dataset.side = side;
        if (tokens) {
          for (const tok of tokens) {
            if (tok.kind === "same" || tok.text.trim() === "") {
              body.append(document.createTextNode(tok.text));
            } else {
              const span = document.createElement("span");
              span.className = side === "A" ? "diff-del" : "diff-ins";
              span.title = side === "A" ? "only in A" : "only in B";
              span.textContent = tok.text;
              body.append(span);
            }
          }
        } else {
          body.textContent = content;
        }
        col.append(body);
        return col;
      };

      const renderSideBySide = () => {
        const existing = out.querySelector(".compare-grid");
        existing?.remove();
        const existingNote = out.querySelector(".compare-diff-note");
        existingNote?.remove();
        const diff = diffCb.checked ? diffWords(aText, bText) : null;
        if (diffCb.checked && !diff) {
          const note = document.createElement("div");
          note.className = "hint compare-diff-note";
          note.textContent = "Word diff unavailable for texts this large — showing plain side-by-side text.";
          out.append(note);
        }
        const grid = document.createElement("div");
        grid.className = "compare-grid";
        grid.append(
          makeColumn("A", runA, aText, aReasoning, diff?.aTokens ?? null),
          makeColumn("B", runB, bText, bReasoning, diff?.bTokens ?? null),
        );
        out.append(grid);
        // Synchronized scrolling (proportional), guarded against loops.
        const bodies = [...grid.querySelectorAll<HTMLDivElement>(".compare-text")];
        let syncing = false;
        bodies.forEach((src, idx) => {
          src.addEventListener("scroll", () => {
            if (!syncCb.checked || syncing) return;
            const dst = bodies[1 - idx];
            if (!dst) return;
            syncing = true;
            const srcMax = src.scrollHeight - src.clientHeight;
            const dstMax = dst.scrollHeight - dst.clientHeight;
            const frac = srcMax > 0 ? src.scrollTop / srcMax : 0;
            dst.scrollTop = frac * Math.max(0, dstMax);
            syncing = false;
          });
        });
      };
      diffCb.addEventListener("change", renderSideBySide);
      renderSideBySide();
    } catch (err) {
      out.textContent = `comparison failed: ${(err as Error).message}`;
    }
  });

  state.events.on("run.completed", () => {
    void refreshExperiments();
  });

  // ---- Pattern Space (M5 slice 2): fit once, project later runs into it ----
  interface PatternFitShape {
    id: string;
    createdAt: string;
    grid: { layerRows: number; expertsPerLayer: number };
    runIds: string[];
    components: number;
    explainedVarianceRatio: number[];
    note: string;
  }
  interface PatternPointShape {
    runId: string;
    label?: string;
    status: string;
    quality: string;
    scores: number[];
    inFit: boolean;
  }
  interface PatternViewShape {
    fit: PatternFitShape | null;
    points: PatternPointShape[];
    unprojectable: { runId: string; label?: string; reason: string }[];
  }
  let patternView: PatternViewShape | undefined;
  /** Canvas hit areas of the last draw (canvas pixels). */
  let patternHit: { x: number; y: number; runId: string }[] = [];

  const shortLabel = (p: { runId: string; label?: string }): string =>
    p.label ?? p.runId.slice(0, 8);

  async function loadPatternSpace(): Promise<void> {
    const id = currentExperiment()?.id;
    if (!id) {
      patternView = undefined;
      el("pattern-status").textContent = "Select an experiment to see its pattern space.";
      renderPatternSpace();
      return;
    }
    try {
      patternView = (await api.getPatternSpace(id)) as unknown as PatternViewShape;
      el("pattern-status").textContent = "";
    } catch (err) {
      patternView = undefined;
      el("pattern-status").textContent = `could not load pattern space: ${(err as Error).message}`;
    }
    renderPatternSpace();
  }

  el<HTMLButtonElement>("pattern-fit-btn").addEventListener("click", async () => {
    const id = currentExperiment()?.id;
    if (!id) return;
    const btn = el<HTMLButtonElement>("pattern-fit-btn");
    btn.disabled = true;
    el("pattern-status").textContent = "Fitting pattern space over the experiment's completed runs…";
    try {
      patternView = (await api.fitPatternSpace(id)) as unknown as PatternViewShape;
      const fit = patternView.fit;
      el("pattern-status").textContent = fit
        ? `Fitted ${fit.runIds.length} run(s) on a ${fit.grid.layerRows}×${fit.grid.expertsPerLayer} grid · ${fit.components} component(s) · ${patternView.points.length} run(s) projected.`
        : "No fit returned.";
    } catch (err) {
      el("pattern-status").textContent = `fit failed: ${(err as Error).message}`;
    } finally {
      btn.disabled = !currentExperiment();
    }
    renderPatternSpace();
  });

  function renderPatternSpace(): void {
    const summary = el("pattern-summary");
    const variance = el("pattern-variance");
    const list = el("pattern-points");
    variance.replaceChildren();
    list.replaceChildren();
    const view = patternView;
    if (!view?.fit) {
      summary.textContent = view
        ? "No pattern space fitted for this experiment yet. “Fit” builds one shared PCA projection over its completed runs; later runs are projected into the same space."
        : "";
      drawPatternScatter();
      return;
    }
    const fit = view.fit;
    const ratios = fit.explainedVarianceRatio;
    summary.textContent =
      `grid ${fit.grid.layerRows}×${fit.grid.expertsPerLayer} · fitted ${fit.runIds.length} run(s) at ${fit.createdAt.replace("T", " ").slice(0, 16)} · ` +
      `${view.points.length} run(s) projected (${view.points.filter((p) => !p.inFit).length} after the fit) · ${fit.components} component(s)`;
    ratios.forEach((ratio, i) => {
      const bar = document.createElement("div");
      bar.className = "variance-bar";
      const fill = document.createElement("div");
      fill.className = "variance-fill";
      fill.style.width = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
      const label = document.createElement("span");
      label.textContent = `PC${i + 1} ${(ratio * 100).toFixed(1)}%`;
      bar.append(fill, label);
      variance.append(bar);
    });
    for (const point of view.points) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `pattern-point${point.inFit ? "" : " projected"}`;
      const scores = point.scores
        .map((s, i) => `PC${i + 1}=${s.toFixed(3)}`)
        .join(" · ") || "no components";
      row.textContent = `${shortLabel(point)} (${point.status}, ${point.quality}${point.inFit ? "" : ", projected"}) · ${scores}`;
      row.title = "Replay this run's recording (never triggers inference)";
      row.addEventListener("click", () => void showRunDetail(point.runId));
      list.append(row);
    }
    for (const skipped of view.unprojectable) {
      const row = document.createElement("div");
      row.className = "hint";
      row.textContent = `${shortLabel(skipped)} not projected: ${skipped.reason}`;
      list.append(row);
    }
    drawPatternScatter();
  }

  function drawPatternScatter(): void {
    const canvas = el<HTMLCanvasElement>("pattern-canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    const pad = 54;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#0a0d0f";
    ctx.fillRect(0, 0, W, H);
    patternHit = [];
    const view = patternView;
    const points = (view?.points ?? []).filter((p) => p.scores.length >= 1);
    if (!view?.fit || points.length === 0) {
      ctx.fillStyle = "#8b98a5";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        view?.fit ? "No run could be projected into this space." : "Fit a pattern space to see the projection.",
        W / 2,
        H / 2,
      );
      return;
    }
    const xs = points.map((p) => p.scores[0]);
    const ys = points.map((p) => (p.scores.length > 1 ? p.scores[1] : 0));
    const scale = (values: number[], from: number, to: number): ((v: number) => number) => {
      let lo = Math.min(0, ...values);
      let hi = Math.max(0, ...values);
      if (hi - lo < 1e-12) {
        lo -= 0.5;
        hi += 0.5;
      }
      return (v) => from + ((v - lo) / (hi - lo)) * (to - from);
    };
    const sx = scale(xs, pad, W - pad);
    const sy = scale(ys, H - pad, pad); // canvas y grows downwards
    const ratios = view.fit.explainedVarianceRatio;
    const pct = (i: number) => (ratios[i] !== undefined ? ` (${(ratios[i] * 100).toFixed(1)}%)` : "");

    // Zero axes = the mean routing pattern of the fitted runs.
    ctx.strokeStyle = "#2b3640";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, sy(0));
    ctx.lineTo(W - pad, sy(0));
    ctx.moveTo(sx(0), pad);
    ctx.lineTo(sx(0), H - pad);
    ctx.stroke();

    ctx.fillStyle = "#8b98a5";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`PC1${pct(0)} →`, W - pad, H - pad + 26);
    ctx.textAlign = "left";
    ctx.fillText(`↑ PC2${pct(1)}`, pad, pad - 12);
    ctx.fillText("origin = mean routing pattern of the fitted runs", sx(0) + 6, sy(0) - 8);

    const palette = ["#4f9dde", "#e0a63c", "#b48ce0", "#7bc47f", "#e06c5c", "#5cc9c0", "#d3d36b", "#e08ac2"];
    points.forEach((p, i) => {
      const x = sx(p.scores[0]);
      const y = sy(p.scores.length > 1 ? p.scores[1] : 0);
      const color = palette[i % palette.length];
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      if (p.inFit) {
        ctx.fillStyle = color;
        ctx.fill();
      } else {
        // Projected after the fit: hollow, so they are visibly not part of it.
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (p.status !== "completed") {
        ctx.strokeStyle = "#e06c5c";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = color;
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(shortLabel(p).slice(0, 18), x + 8, y + 4);
      patternHit.push({ x, y, runId: p.runId });
    });
  }

  el<HTMLCanvasElement>("pattern-canvas").addEventListener("click", (event) => {
    const canvas = el<HTMLCanvasElement>("pattern-canvas");
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * canvas.height;
    let best: { dist: number; runId: string } | undefined;
    for (const hit of patternHit) {
      const dist = Math.hypot(hit.x - x, hit.y - y);
      if (dist < 12 && (!best || dist < best.dist)) best = { dist, runId: hit.runId };
    }
    if (best) void showRunDetail(best.runId);
  });

  // Stepper reacts to typing a draft and to sent chat messages (typed event).
  el<HTMLTextAreaElement>("prompt-input").addEventListener("input", renderStepper);
  state.events.on("chat.updated", () => renderStepper());

  void refreshExperiments();
  return { refreshExperiments };
}
