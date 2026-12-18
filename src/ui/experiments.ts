import { api } from "./api.js";
import { collectSettings, el, escapeHtml, type CompanionState } from "./state.js";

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
    for (const id of ["run-baseline-btn", "run-repeat-btn", "run-sweep-btn", "variant-add-btn", "exp-delete-btn"]) {
      el<HTMLButtonElement>(id).disabled = !has;
    }
    el<HTMLButtonElement>("run-variants-btn").disabled = !has || variants.length === 0;
    const exportLink = el<HTMLAnchorElement>("exp-export-link");
    exportLink.hidden = !has;
    if (has) exportLink.href = `/api/experiments/${state.selectedExperimentId}/export`;
  }

  function renderVariantList(): void {
    el("variant-list").textContent =
      variants.length > 0 ? `variants: ${variants.map((v) => v.label).join(", ")}` : "";
    el<HTMLButtonElement>("run-variants-btn").disabled =
      !currentExperiment() || variants.length === 0;
  }

  function renderRuns(): void {
    const exp = currentExperiment();
    const table = el<HTMLTableElement>("runs-table");
    table.replaceChildren();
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
    syncButtons();
    renderRuns();
    renderVariantList();
  }

  async function pollJob(jobId: string): Promise<void> {
    for (;;) {
      const job = (await api.getJob(jobId).catch(() => undefined)) as AnyRecord | undefined;
      if (!job) {
        jobStatus.textContent = "job state unavailable";
        return;
      }
      jobStatus.textContent = `job ${String(job.kind)}: ${String(job.status)} — ${String(job.completed)}/${String(job.total)} runs`;
      if (job.status === "completed" || job.status === "failed") {
        if (job.error) jobStatus.textContent += ` · error: ${String(job.error)}`;
        state.events.emit("run.completed", { jobId });
        await refreshExperiments();
        return;
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  function startJob(job: AnyRecord): void {
    void pollJob(String(job.id));
  }

  el<HTMLButtonElement>("exp-freeze-btn").addEventListener("click", async () => {
    const title = el<HTMLInputElement>("exp-title").value.trim() || "Untitled experiment";
    const systemPrompt = el<HTMLTextAreaElement>("system-prompt").value.trim();
    const created = await api.createExperiment({
      title,
      systemPrompt,
      messages: state.messages.map((m) => ({ role: m.role, content: m.content })),
      settings: collectSettings(),
      variedVariables: [],
    }).catch((err) => {
      jobStatus.textContent = `freeze failed: ${(err as Error).message}`;
      return undefined;
    });
    if (!created) return;
    state.selectedExperimentId = String(created.id);
    state.select({ experimentId: state.selectedExperimentId });
    await refreshExperiments();
    jobStatus.textContent = `frozen experiment "${title}" — input and baseline settings are now immutable for runs`;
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
  el<HTMLButtonElement>("run-repeat-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    const count = Math.max(1, Number(el<HTMLInputElement>("repeat-count").value) || 1);
    startJob(await api.repeat(id, { count, settings: collectSettings() }));
  });
  el<HTMLButtonElement>("run-sweep-btn").addEventListener("click", async () => {
    const id = guard();
    if (!id) return;
    const param = el<HTMLSelectElement>("sweep-param").value;
    const values = el<HTMLInputElement>("sweep-values").value
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (values.length === 0) {
      jobStatus.textContent = "sweep needs at least one numeric value";
      return;
    }
    const trials = Math.max(1, Number(el<HTMLInputElement>("sweep-trials").value) || 1);
    startJob(await api.sweep(id, { param, values, trialsPerSetting: trials, settings: collectSettings() }));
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
    startJob(await api.promptVariants(id, queued));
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
      const grid = document.createElement("div");
      grid.className = "compare-grid";
      for (const [label, run] of [["A", runA], ["B", runB]] as const) {
        const col = document.createElement("div");
        col.className = "compare-col";
        const head = document.createElement("strong");
        head.textContent = `Response ${label} — ${String(run.label ?? "")} (main text, escaped; no HTML execution)`;
        const pre = document.createElement("pre");
        pre.textContent = String((run.output as AnyRecord)?.content ?? "");
        col.append(head, pre);
        grid.append(col);
      }
      out.append(grid);
    } catch (err) {
      out.textContent = `comparison failed: ${(err as Error).message}`;
    }
  });

  state.events.on("run.completed", () => {
    void refreshExperiments();
  });

  void refreshExperiments();
  return { refreshExperiments };
}
