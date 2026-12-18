import { api } from "./api.js";
import {
  clampTimelineIndex,
  cumulativePickCounts,
  recordedGridDims,
  summarizeRoute,
} from "../analysis/timeline.js";
import type { NormalizedRoute } from "../contracts/telemetry.js";
import { el, type CompanionState } from "./state.js";

interface SnapshotShape {
  schemaVersion?: number;
  boot?: string | number;
  model?: string;
  engine?: string;
  stale?: boolean;
  simulated?: boolean;
  tokensShown?: boolean;
  layers?: number[];
  expertsPerLayer?: number;
  states?: string[] | null;
  routeSeq?: number;
  busy?: boolean;
  quality?: string;
  routes?: Array<{
    seq: number;
    pos?: number;
    picks?: Array<{ layerRow: number; layer?: number; expert: number; sharePermille: number; missed: boolean }>;
  }>;
}

interface RecordedTelemetryShape {
  quality?: string;
  correlation?: string;
  correlationNote?: string;
  gapsDetected?: number;
  schemaVersion?: number;
  simulated?: boolean;
  routes?: NormalizedRoute[];
  latestSnapshot?: { layers?: number[]; expertsPerLayer?: number; simulated?: boolean };
}

interface RunDetailShape {
  id: string;
  label?: string;
  status?: string;
  engine?: { simulated?: boolean };
  telemetry?: RecordedTelemetryShape;
}

const STATE_COLORS = ["#39424a", "#3f7d4e", "#c98a2d", "#4f9dde"];
const PICK_COLOR = "#4f9dde";
const MISSED_COLOR = "#e06c5c";
const EMPTY_CELL = "#232a30";

export function initExpertMap(state: CompanionState): void {
  const canvas = el<HTMLCanvasElement>("expert-canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  type Ctx = NonNullable<typeof ctx>;
  const drawing: Ctx = ctx;

  const metaEl = el("expert-meta");
  const selectionEl = el("expert-selection");
  const layerSelect = el<HTMLSelectElement>("expert-layer");
  const modeSelect = el<HTMLSelectElement>("expert-mode");
  const pollingToggle = el<HTMLInputElement>("expert-polling");
  const sourceSelect = el<HTMLSelectElement>("expert-source");
  const runSelect = el<HTMLSelectElement>("expert-run-select");
  const runHint = el("expert-run-hint");
  const timelineDiv = el("expert-timeline");
  const tlRange = el<HTMLInputElement>("expert-tl-range");
  const tlPrev = el<HTMLButtonElement>("expert-tl-prev");
  const tlNext = el<HTMLButtonElement>("expert-tl-next");
  const tlCumulative = el<HTMLInputElement>("expert-tl-cumulative");
  const tlLabel = el("expert-timeline-label");
  const correlationNote = el("expert-correlation-note");

  // ---- live state ----
  let snapshot: SnapshotShape | undefined;
  let lastBoot: string | number | undefined;
  const seenRoutes = new Set<string>();
  const frequency = new Map<string, number>();
  let maxFrequency = 1;

  // ---- recorded-run timeline state (M4 slice 1) ----
  let source: "live" | "recorded" = "live";
  let recordedRun: RunDetailShape | undefined;
  let timelineIndex = 0;

  function refreshLayerOptionsFor(layers: number[]): void {
    const current = layerSelect.value;
    layerSelect.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "all";
    layerSelect.append(all);
    layers.forEach((layer, row) => {
      const opt = document.createElement("option");
      opt.value = String(row);
      opt.textContent = `row ${row} (layer ${layer})`;
      layerSelect.append(opt);
    });
    layerSelect.value = [...layerSelect.options].some((o) => o.value === current) ? current : "";
  }

  function drawLive(): void {
    const layers = snapshot?.layers ?? [];
    const experts = snapshot?.expertsPerLayer ?? 0;
    const w = canvas.width;
    const h = canvas.height;
    drawing.clearRect(0, 0, w, h);
    if (!snapshot || layers.length === 0 || experts === 0) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText(
        snapshot?.quality === "unsupported"
          ? "Telemetry unsupported by this engine (see Capabilities)."
          : "No expert-map snapshot yet.",
        12, 24,
      );
      return;
    }
    const cellW = w / experts;
    const cellH = h / layers.length;
    const mode = modeSelect.value;
    const selectedRow = layerSelect.value === "" ? undefined : Number(layerSelect.value);
    for (let row = 0; row < layers.length; row++) {
      const states = snapshot.states?.[row] ?? "";
      for (let expert = 0; expert < experts; expert++) {
        let color: string;
        if (mode === "frequency") {
          const count = frequency.get(`${row}:${expert}`) ?? 0;
          const t = Math.min(1, count / maxFrequency);
          color = count === 0 ? EMPTY_CELL : `rgba(79,157,222,${0.25 + 0.75 * t})`;
        } else {
          const digit = states[expert] ?? "0";
          color = STATE_COLORS[Number(digit)] ?? STATE_COLORS[0];
        }
        drawing.fillStyle = color;
        drawing.globalAlpha = selectedRow !== undefined && selectedRow !== row ? 0.25 : 1;
        drawing.fillRect(expert * cellW + 0.5, row * cellH + 0.5, Math.max(1, cellW - 1), Math.max(1, cellH - 1));
      }
    }
    drawing.globalAlpha = 1;
  }

  function recordedRoutes(): NormalizedRoute[] {
    return recordedRun?.telemetry?.routes ?? [];
  }

  function drawRecorded(): void {
    const w = canvas.width;
    const h = canvas.height;
    drawing.clearRect(0, 0, w, h);
    const routes = recordedRoutes();
    if (!recordedRun) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText("Select a recorded run to scrub its timeline.", 12, 24);
      return;
    }
    if (routes.length === 0) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText(
        `This run recorded no routes (telemetry quality: ${recordedRun.telemetry?.quality ?? "unknown"}).`,
        12, 24,
      );
      return;
    }
    const dims = recordedGridDims(routes, recordedRun.telemetry?.latestSnapshot);
    const idx = clampTimelineIndex(timelineIndex, routes.length);
    const summary = summarizeRoute(routes[idx], idx);
    const cumulative = tlCumulative.checked
      ? cumulativePickCounts(routes, idx + 1)
      : undefined;
    const cellW = w / dims.experts;
    const cellH = h / dims.rows;
    const selectedRow = layerSelect.value === "" ? undefined : Number(layerSelect.value);
    for (let row = 0; row < dims.rows; row++) {
      for (let expert = 0; expert < dims.experts; expert++) {
        const key = `${row}:${expert}`;
        let color = EMPTY_CELL;
        if (cumulative) {
          const count = cumulative.counts.get(key) ?? 0;
          if (count > 0) {
            const t = Math.min(1, count / cumulative.max);
            color = `rgba(79,157,222,${0.25 + 0.75 * t})`;
          }
        } else if (summary.pickedShares.has(key)) {
          color = summary.missedCells.has(key) ? MISSED_COLOR : PICK_COLOR;
        }
        drawing.fillStyle = color;
        drawing.globalAlpha = selectedRow !== undefined && selectedRow !== row ? 0.25 : 1;
        drawing.fillRect(expert * cellW + 0.5, row * cellH + 0.5, Math.max(1, cellW - 1), Math.max(1, cellH - 1));
      }
    }
    drawing.globalAlpha = 1;
  }

  function draw(): void {
    if (source === "recorded") drawRecorded();
    else drawLive();
  }

  /** Reflect the current timeline position in label/controls and emit shared selection. */
  function applyTimelinePosition(emitSelection = true): void {
    const routes = recordedRoutes();
    const idx = clampTimelineIndex(timelineIndex, routes.length);
    timelineIndex = idx < 0 ? 0 : idx;
    const hasRoutes = routes.length > 0;
    tlRange.disabled = !hasRoutes;
    tlPrev.disabled = !hasRoutes || timelineIndex <= 0;
    tlNext.disabled = !hasRoutes || timelineIndex >= routes.length - 1;
    if (!recordedRun) {
      tlLabel.textContent = "No recorded run loaded.";
      return;
    }
    if (!hasRoutes) {
      tlLabel.textContent = `Run has no recorded routes (telemetry quality: ${recordedRun.telemetry?.quality ?? "unknown"}).`;
      return;
    }
    const route = routes[timelineIndex];
    const summary = summarizeRoute(route, timelineIndex);
    tlRange.value = String(timelineIndex);
    const tokenText = summary.tokenText ?? "(not exposed upstream for this route)";
    tlLabel.textContent =
      `Route ${timelineIndex + 1}/${routes.length} · seq ${summary.seq} · pos ${summary.pos ?? "?"} · ` +
      `token fed into pass: ${JSON.stringify(tokenText)} · picks ${summary.totalPicks} (missed ${summary.missedPicks})` +
      (tlCumulative.checked ? " · cumulative view" : " · single-pass view (blue = picked, red = missed/skipped)");
    if (emitSelection && recordedRun) {
      state.events.emit("timeline.positionChanged", {
        runId: recordedRun.id,
        timelinePosition: timelineIndex,
      });
      state.select({
        runId: recordedRun.id,
        telemetrySequence: summary.seq,
        ...(summary.pos !== undefined ? { tokenPosition: summary.pos } : {}),
      });
    }
  }

  async function loadRecordedRun(runId: string): Promise<void> {
    if (!runId) {
      recordedRun = undefined;
      correlationNote.hidden = true;
      drawRecorded();
      applyTimelinePosition(false);
      return;
    }
    try {
      const run = (await api.getRun(runId)) as unknown as RunDetailShape;
      recordedRun = run;
      timelineIndex = 0;
      const routes = recordedRoutes();
      tlRange.max = String(Math.max(0, routes.length - 1));
      tlRange.value = "0";
      const tel = run.telemetry;
      const dims = recordedGridDims(routes, tel?.latestSnapshot);
      refreshLayerOptionsFor(dims.layers);
      const simulated = run.engine?.simulated || tel?.simulated ? " · SIMULATED" : "";
      metaEl.textContent =
        `recorded run ${run.label ?? run.id.slice(0, 8)} · status=${run.status ?? "?"} · ` +
        `telemetry quality=${tel?.quality ?? "?"} · correlation=${tel?.correlation ?? "?"} · ` +
        `routes=${routes.length} · gaps=${tel?.gapsDetected ?? "?"} · schema=${tel?.schemaVersion ?? "?"}${simulated}`;
      // The correlation caveat is part of the view, not a footnote elsewhere.
      correlationNote.hidden = false;
      correlationNote.textContent =
        `Alignment caveat (${tel?.correlation ?? "unknown"}): ${tel?.correlationNote ?? "No correlation note recorded."} ` +
        `Route tokens (when shown) are the text fed INTO each pass — it predicts the following token, so mapping routes onto output text is approximate.`;
      drawRecorded();
      applyTimelinePosition(false);
    } catch (err) {
      metaEl.textContent = `could not load recorded run: ${(err as Error).message}`;
    }
  }

  async function loadRunOptions(): Promise<void> {
    try {
      const experiments = (await api.listExperiments()) as unknown as Array<{
        id: string;
        title: string;
        runs: Array<{ id: string; label?: string; status: string; telemetryQuality: string; simulated?: boolean }>;
      }>;
      const current = runSelect.value;
      runSelect.replaceChildren();
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "— select recorded run —";
      runSelect.append(placeholder);
      let optionCount = 0;
      for (const exp of experiments) {
        if (exp.runs.length === 0) continue;
        const group = document.createElement("optgroup");
        group.label = exp.title;
        for (const run of exp.runs) {
          const opt = document.createElement("option");
          opt.value = run.id;
          opt.textContent = `${run.label ?? run.id.slice(0, 8)} (${run.status}, telemetry: ${run.telemetryQuality}${run.simulated ? ", simulated" : ""})`;
          group.append(opt);
          optionCount++;
        }
        runSelect.append(group);
      }
      const wanted = current || state.selection.runId || "";
      if (wanted && [...runSelect.options].some((o) => o.value === wanted)) {
        runSelect.value = wanted;
      }
      if (optionCount === 0) runHint.textContent = "No recorded runs yet — run an experiment first.";
    } catch {
      runHint.textContent = "Could not load recorded runs.";
    }
  }

  async function poll(): Promise<void> {
    try {
      const snap = (await api.latestTelemetry()) as SnapshotShape;
      snapshot = snap;
      if (snap.boot !== undefined && lastBoot !== undefined && snap.boot !== lastBoot) {
        seenRoutes.clear();
        frequency.clear();
        maxFrequency = 1;
        state.events.emit("telemetry.gapDetected", { reason: "boot-changed", boot: snap.boot });
      }
      if (snap.boot !== undefined) lastBoot = snap.boot;
      let newRoutes = 0;
      for (const route of snap.routes ?? []) {
        const key = `${String(snap.boot ?? "")}:${route.seq}`;
        if (seenRoutes.has(key)) continue;
        seenRoutes.add(key);
        newRoutes++;
        for (const pick of route.picks ?? []) {
          const k = `${pick.layerRow}:${pick.expert}`;
          const next = (frequency.get(k) ?? 0) + 1;
          frequency.set(k, next);
          if (next > maxFrequency) maxFrequency = next;
        }
      }
      if (newRoutes > 0) state.events.emit("telemetry.received", { routeSeq: snap.routeSeq });
      refreshLayerOptionsFor(snapshot.layers ?? []);
      if (source === "live") drawLive();
      const sim = snap.simulated ? " · SIMULATED" : "";
      if (source === "live") {
        metaEl.textContent =
          `engine=${snap.engine ?? "?"} model=${snap.model ?? "?"} schema=${snap.schemaVersion ?? "?"} ` +
          `boot=${String(snap.boot ?? "?")} route_seq=${snap.routeSeq ?? 0} busy=${String(snap.busy ?? "?")} ` +
          `stale=${String(snap.stale ?? false)} tokens_shown=${String(snap.tokensShown ?? false)}${sim}` +
          (snap.quality === "unsupported" ? " · quality: unsupported" : "");
      }
    } catch (err) {
      if (source === "live") metaEl.textContent = `telemetry poll failed: ${(err as Error).message}`;
    }
  }

  canvas.addEventListener("click", (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;

    if (source === "recorded") {
      const routes = recordedRoutes();
      if (routes.length === 0) return;
      const dims = recordedGridDims(routes, recordedRun?.telemetry?.latestSnapshot);
      const row = Math.min(dims.rows - 1, Math.floor((y / canvas.height) * dims.rows));
      const expert = Math.min(dims.experts - 1, Math.floor((x / canvas.width) * dims.experts));
      const idx = clampTimelineIndex(timelineIndex, routes.length);
      const summary = summarizeRoute(routes[idx], idx);
      const key = `${row}:${expert}`;
      const share = summary.pickedShares.get(key);
      const cumCount = cumulativePickCounts(routes, idx + 1).counts.get(key) ?? 0;
      selectionEl.textContent =
        `Layer row ${row} (model layer ${dims.layers[row]}), expert ${expert} — ` +
        (share !== undefined
          ? `picked in route seq ${summary.seq} (observed share ${share}‰${summary.missedCells.has(key) ? ", missed/skipped in that pass" : ""})`
          : `not picked in route seq ${summary.seq}`) +
        ` · cumulative picks up to here: ${cumCount}. Association within a window-correlated recording only.`;
      layerSelect.value = String(row);
      drawRecorded();
      state.select({ layerId: dims.layers[row], expertId: expert, telemetrySequence: summary.seq });
      return;
    }

    const layers = snapshot?.layers ?? [];
    const experts = snapshot?.expertsPerLayer ?? 0;
    if (layers.length === 0 || experts === 0) return;
    const row = Math.min(layers.length - 1, Math.floor((y / canvas.height) * layers.length));
    const expert = Math.min(experts - 1, Math.floor((x / canvas.width) * experts));
    const count = frequency.get(`${row}:${expert}`) ?? 0;
    selectionEl.textContent =
      `Layer row ${row} (model layer ${layers[row]}), expert ${expert}: ${count} observed pick(s) this session. ` +
      `Association only — not a semantic identity or contribution share.`;
    layerSelect.value = String(row);
    drawLive();
    state.select({ layerId: layers[row], expertId: expert });
  });

  layerSelect.addEventListener("change", () => {
    draw();
    if (layerSelect.value !== "") {
      const row = Number(layerSelect.value);
      const layers =
        source === "recorded"
          ? recordedRun
            ? recordedGridDims(recordedRoutes(), recordedRun.telemetry?.latestSnapshot).layers
            : snapshot?.layers
          : snapshot?.layers;
      state.select({ layerId: layers?.[row] });
    }
  });
  modeSelect.addEventListener("change", draw);

  // ---- source switching + timeline controls ----
  sourceSelect.addEventListener("change", () => {
    source = sourceSelect.value === "recorded" ? "recorded" : "live";
    const recorded = source === "recorded";
    runSelect.hidden = !recorded;
    timelineDiv.hidden = !recorded;
    pollingToggle.disabled = recorded;
    if (recorded) {
      void (async () => {
        await loadRunOptions();
        const id = runSelect.value || state.selection.runId || "";
        if (id) await loadRecordedRun(id);
        else drawRecorded();
      })();
    } else {
      correlationNote.hidden = true;
      void poll();
    }
  });

  runSelect.addEventListener("change", () => {
    void loadRecordedRun(runSelect.value);
  });

  tlRange.addEventListener("input", () => {
    timelineIndex = Number(tlRange.value);
    drawRecorded();
    applyTimelinePosition();
  });
  tlPrev.addEventListener("click", () => {
    timelineIndex -= 1;
    drawRecorded();
    applyTimelinePosition();
  });
  tlNext.addEventListener("click", () => {
    timelineIndex += 1;
    drawRecorded();
    applyTimelinePosition();
  });
  tlCumulative.addEventListener("change", () => {
    drawRecorded();
    applyTimelinePosition(false);
  });

  // Shared selection: a run picked in the Experiments panel becomes the
  // timeline candidate here (loaded immediately in recorded mode).
  state.events.on("run.selected", (event) => {
    const runId = (event.payload as { runId?: string } | undefined)?.runId;
    if (!runId) return;
    runHint.textContent = `Run selected elsewhere (${runId.slice(0, 8)}…).`;
    if ([...runSelect.options].some((o) => o.value === runId)) {
      runSelect.value = runId;
    }
    if (source === "recorded") void loadRecordedRun(runId);
  });
  state.events.on("run.completed", () => {
    void loadRunOptions();
  });

  // Tabs: companion (own canvas) vs stock upstream page via iframe.
  const tabCompanion = el<HTMLButtonElement>("tab-companion");
  const tabStock = el<HTMLButtonElement>("tab-stock");
  const companionView = el("expert-companion");
  const stockView = el("expert-stock");
  function activateStock(): void {
    tabStock.classList.add("active");
    tabCompanion.classList.remove("active");
    companionView.hidden = true;
    stockView.hidden = false;
    const frame = el<HTMLIFrameElement>("stock-frame");
    if (!frame.src) frame.src = "/expert-map";
  }
  function activateCompanion(): void {
    tabCompanion.classList.add("active");
    tabStock.classList.remove("active");
    companionView.hidden = false;
    stockView.hidden = true;
    if (source === "live") void poll();
    else drawRecorded();
  }
  tabStock.addEventListener("click", activateStock);
  tabCompanion.addEventListener("click", activateCompanion);

  void poll();
  void loadRunOptions();
  setInterval(() => {
    if (pollingToggle.checked && !companionView.hidden && source === "live") void poll();
  }, 1000);
}
