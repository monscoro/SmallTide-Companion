import { api } from "./api.js";
import {
  alignRouteToOutput,
  classifyCell,
  clampTimelineIndex,
  cumulativePickCounts,
  indexAtFraction,
  indexFraction,
  jaccardSets,
  pickSetAt,
  recordedGridDims,
  segmentsForOutput,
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
  output?: {
    content?: string;
    reasoning?: string;
    segments?: Array<{ kind: string; text: string }>;
  };
  telemetry?: RecordedTelemetryShape;
}

type CompareView = "difference" | "side-by-side" | "a" | "b";

const STATE_COLORS = ["#39424a", "#3f7d4e", "#c98a2d", "#4f9dde"];
const PICK_COLOR = "#4f9dde";
const MISSED_COLOR = "#e06c5c";
const ONLY_A_COLOR = "#e0a63c";
const ONLY_B_COLOR = "#b48ce0";
const EMPTY_CELL = "#232a30";
const CLASS_COLORS: Record<string, string> = {
  both: PICK_COLOR,
  onlyA: ONLY_A_COLOR,
  onlyB: ONLY_B_COLOR,
  missed: MISSED_COLOR,
  none: EMPTY_CELL,
};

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
  const compareSelect = el<HTMLSelectElement>("expert-compare-select");
  const compareViewSelect = el<HTMLSelectElement>("expert-compare-view");
  const tlSync = el<HTMLInputElement>("expert-tl-sync");
  const compareBRow = el("expert-compare-b-row");
  const tlRangeB = el<HTMLInputElement>("expert-tl-range-b");
  const tlBPrev = el<HTMLButtonElement>("expert-tl-b-prev");
  const tlBNext = el<HTMLButtonElement>("expert-tl-b-next");
  const compareLabel = el("expert-compare-label");
  const compareLegend = el("expert-compare-legend");
  const alignDiv = el("expert-align");
  const alignToggle = el<HTMLInputElement>("expert-align-toggle");
  const alignBody = el("expert-align-body");
  const alignLabel = el("expert-align-label");
  const alignWindow = el("expert-align-window");

  // ---- live state ----
  let snapshot: SnapshotShape | undefined;
  let lastBoot: string | number | undefined;
  const seenRoutes = new Set<string>();
  const frequency = new Map<string, number>();
  let maxFrequency = 1;

  // ---- recorded-run timeline state (M4 slices 1–2) ----
  let source: "live" | "recorded" = "live";
  let recordedRun: RunDetailShape | undefined; // run A (primary)
  let compareRun: RunDetailShape | undefined; // run B (comparison)
  let timelineIndex = 0; // A position
  let compareIndex = 0; // B position

  const compareView = (): CompareView =>
    (compareViewSelect.value as CompareView) || "difference";
  const useCompare = () => Boolean(compareRun) && recordedRun !== undefined;
  const routesOf = (run?: RunDetailShape): NormalizedRoute[] => run?.telemetry?.routes ?? [];
  const dimsOf = (run?: RunDetailShape) =>
    recordedGridDims(routesOf(run), run?.telemetry?.latestSnapshot);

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

  /** Draw one run's frame (single-pass or cumulative) into a horizontal region. */
  function drawFrameRegion(
    x0: number,
    widthPx: number,
    routes: NormalizedRoute[],
    index: number,
    dims: ReturnType<typeof recordedGridDims>,
  ): void {
    const h = canvas.height;
    const idx = clampTimelineIndex(index, routes.length);
    if (idx < 0 || dims.rows === 0 || dims.experts === 0) return;
    const summary = summarizeRoute(routes[idx], idx);
    const cumulative = tlCumulative.checked
      ? cumulativePickCounts(routes, idx + 1)
      : undefined;
    const cellW = widthPx / dims.experts;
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
        drawing.fillRect(x0 + expert * cellW + 0.5, row * cellH + 0.5, Math.max(1, cellW - 1), Math.max(1, cellH - 1));
      }
    }
    drawing.globalAlpha = 1;
  }

  function drawDifferenceRegion(routesA: NormalizedRoute[], routesB: NormalizedRoute[]): void {
    const w = canvas.width;
    const h = canvas.height;
    const dims = dimsOf(recordedRun);
    const idxA = clampTimelineIndex(timelineIndex, routesA.length);
    const idxB = clampTimelineIndex(compareIndex, routesB.length);
    if (idxA < 0 || idxB < 0) return;
    const cumulative = tlCumulative.checked;
    const sumA = summarizeRoute(routesA[idxA], idxA);
    const sumB = summarizeRoute(routesB[idxB], idxB);
    const cumA = cumulative ? cumulativePickCounts(routesA, idxA + 1).counts : undefined;
    const cumB = cumulative ? cumulativePickCounts(routesB, idxB + 1).counts : undefined;
    const cellW = w / dims.experts;
    const cellH = h / dims.rows;
    const selectedRow = layerSelect.value === "" ? undefined : Number(layerSelect.value);
    for (let row = 0; row < dims.rows; row++) {
      for (let expert = 0; expert < dims.experts; expert++) {
        const key = `${row}:${expert}`;
        const inA = cumulative ? (cumA?.has(key) ?? false) : sumA.pickedShares.has(key);
        const inB = cumulative ? (cumB?.has(key) ?? false) : sumB.pickedShares.has(key);
        const cls = cumulative
          ? classifyCell(inA, inB, false, false)
          : classifyCell(inA, inB, sumA.missedCells.has(key), sumB.missedCells.has(key));
        drawing.fillStyle = CLASS_COLORS[cls];
        drawing.globalAlpha = selectedRow !== undefined && selectedRow !== row ? 0.25 : 1;
        drawing.fillRect(expert * cellW + 0.5, row * cellH + 0.5, Math.max(1, cellW - 1), Math.max(1, cellH - 1));
      }
    }
    drawing.globalAlpha = 1;
  }

  function drawSideBySide(): void {
    const w = canvas.width;
    const routesA = routesOf(recordedRun);
    const routesB = routesOf(compareRun);
    drawFrameRegion(0, w / 2, routesA, timelineIndex, dimsOf(recordedRun));
    drawFrameRegion(w / 2, w / 2, routesB, compareIndex, dimsOf(compareRun));
    drawing.fillStyle = "#d7e0e6";
    drawing.fillRect(w / 2 - 1, 0, 2, canvas.height);
    drawing.font = "bold 13px system-ui";
    drawing.fillText("A", 6, 16);
    drawing.fillText("B", w / 2 + 6, 16);
  }

  function drawRecorded(): void {
    const w = canvas.width;
    const h = canvas.height;
    drawing.clearRect(0, 0, w, h);
    if (!recordedRun) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText("Select a recorded run to scrub its timeline.", 12, 24);
      return;
    }
    const routesA = routesOf(recordedRun);
    const routesB = routesOf(compareRun);
    const view = compareViewSelect.value as CompareView;
    if (useCompare() && view === "b") {
      if (routesB.length === 0) {
        drawing.fillStyle = "#8fa1ad";
        drawing.font = "14px system-ui";
        drawing.fillText(`Run B recorded no routes (quality: ${compareRun?.telemetry?.quality ?? "?"}).`, 12, 24);
        return;
      }
      drawFrameRegion(0, w, routesB, compareIndex, dimsOf(compareRun));
      return;
    }
    if (routesA.length === 0 && !(useCompare() && view === "side-by-side")) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText(`This run recorded no routes (telemetry quality: ${recordedRun.telemetry?.quality ?? "unknown"}).`, 12, 24);
      return;
    }
    if (useCompare() && view === "side-by-side") {
      drawSideBySide();
      return;
    }
    if (useCompare() && view === "difference") {
      const dimsA = dimsOf(recordedRun);
      const dimsB = dimsOf(compareRun);
      const sameGrid = dimsA.rows === dimsB.rows && dimsA.experts === dimsB.experts;
      if (!sameGrid || routesB.length === 0) {
        // Honest fallback: different grids cannot be overlaid cell-wise.
        drawSideBySide();
        return;
      }
      drawDifferenceRegion(routesA, routesB);
      return;
    }
    drawFrameRegion(0, w, routesA, timelineIndex, dimsOf(recordedRun));
  }

  function draw(): void {
    if (source === "recorded") drawRecorded();
    else drawLive();
  }

  function updateCompareLabel(): void {
    const hasCompare = useCompare();
    compareLegend.hidden = !(
      hasCompare &&
      compareView() === "difference" &&
      dimsOf(recordedRun).rows === dimsOf(compareRun).rows &&
      dimsOf(recordedRun).experts === dimsOf(compareRun).experts
    );
    compareBRow.hidden = !(hasCompare && !tlSync.checked);
    if (!hasCompare) {
      compareLabel.textContent = "";
      return;
    }
    const routesA = routesOf(recordedRun);
    const routesB = routesOf(compareRun);
    const idxA = clampTimelineIndex(timelineIndex, routesA.length);
    const idxB = clampTimelineIndex(compareIndex, routesB.length);
    const cum = tlCumulative.checked;
    const jac = jaccardSets(
      pickSetAt(routesA, Math.max(0, idxA), cum),
      pickSetAt(routesB, Math.max(0, idxB), cum),
    );
    const dimsA = dimsOf(recordedRun);
    const dimsB = dimsOf(compareRun);
    const sameGrid = dimsA.rows === dimsB.rows && dimsA.experts === dimsB.experts;
    const seqA = idxA >= 0 ? routesA[idxA].seq : "?";
    const seqB = idxB >= 0 ? routesB[idxB].seq : "?";
    compareLabel.textContent =
      `Compare A (${recordedRun?.label ?? recordedRun?.id.slice(0, 8)}) @ ${idxA + 1}/${routesA.length} (seq ${seqA})` +
      ` vs B (${compareRun?.label ?? compareRun?.id.slice(0, 8)}) @ ${idxB + 1}/${routesB.length} (seq ${seqB})` +
      ` · frame-set Jaccard ${jac === null ? "— (both empty)" : jac.toFixed(3)}${cum ? " (cumulative sets)" : ""}` +
      ` · view=${compareView()}${tlSync.checked ? " · synced by relative position" : ""}` +
      ` · B telemetry: ${compareRun?.telemetry?.quality ?? "?"}/${compareRun?.telemetry?.correlation ?? "?"}` +
      (compareView() === "difference" && !sameGrid
        ? " · grid dimensions differ — difference map unavailable, showing side-by-side instead."
        : "");
  }

  /**
   * Approximate output alignment for run A at the current timeline position.
   * Relative-progress estimate only — see alignRouteToOutput honesty notes.
   * Text is always set via textContent (never rendered as HTML).
   */
  function updateAlignment(): void {
    if (!recordedRun) {
      alignLabel.textContent = "";
      alignWindow.textContent = "";
      return;
    }
    const routes = routesOf(recordedRun);
    const { segments, assumedOrder } = segmentsForOutput(recordedRun.output ?? {
      content: "",
      reasoning: "",
    });
    const alignment = alignRouteToOutput(timelineIndex, routes.length, segments);
    if (!alignment) {
      alignLabel.textContent =
        routes.length === 0
          ? "No recorded routes to align."
          : "No recorded output text to align.";
      alignWindow.textContent = "";
      return;
    }
    const joined = segments.map((s) => s.text).join("");
    const start = Math.max(0, alignment.globalChar - 70);
    const end = Math.min(joined.length, alignment.globalChar + 110);
    alignWindow.textContent =
      (start > 0 ? "… " : "") +
      joined.slice(start, alignment.globalChar) +
      "▸" +
      joined.slice(alignment.globalChar, end) +
      (end < joined.length ? " …" : "");
    alignLabel.textContent =
      `≈ output char ${alignment.globalChar} / ${alignment.totalChars} (±${alignment.uncertaintyChars}) · ` +
      `segment ${alignment.segmentIndex + 1} (${alignment.kind}) char ${alignment.charInSegment} · ` +
      `relative-progress estimate${assumedOrder ? " · segment order assumed (run predates segment recording)" : " · recorded emission order"} · run A`;
  }

  /** Reflect run-A timeline position (label/controls), sync B, emit shared selection. */
  function applyTimelinePosition(emitSelection = true): void {
    const routes = routesOf(recordedRun);
    const idx = clampTimelineIndex(timelineIndex, routes.length);
    timelineIndex = idx < 0 ? 0 : idx;
    const hasRoutes = routes.length > 0;
    tlRange.disabled = !hasRoutes;
    tlPrev.disabled = !hasRoutes || timelineIndex <= 0;
    tlNext.disabled = !hasRoutes || timelineIndex >= routes.length - 1;
    if (!recordedRun) {
      tlLabel.textContent = "No recorded run loaded.";
      updateCompareLabel();
      updateAlignment();
      return;
    }
    if (!hasRoutes) {
      tlLabel.textContent = `Run has no recorded routes (telemetry quality: ${recordedRun.telemetry?.quality ?? "unknown"}).`;
      updateCompareLabel();
      updateAlignment();
      return;
    }
    // Sync B by relative position (absolute indexes across different-length
    // recordings would pretend an alignment that window correlation cannot prove).
    if (useCompare() && tlSync.checked) {
      compareIndex = indexAtFraction(
        indexFraction(timelineIndex, routes.length),
        routesOf(compareRun).length,
      );
      if (compareIndex < 0) compareIndex = 0;
      tlRangeB.value = String(compareIndex);
    }
    const route = routes[timelineIndex];
    const summary = summarizeRoute(route, timelineIndex);
    tlRange.value = String(timelineIndex);
    const tokenText = summary.tokenText ?? "(not exposed upstream for this route)";
    tlLabel.textContent =
      `Route ${timelineIndex + 1}/${routes.length} · seq ${summary.seq} · pos ${summary.pos ?? "?"} · ` +
      `token fed into pass: ${JSON.stringify(tokenText)} · picks ${summary.totalPicks} (missed ${summary.missedPicks})` +
      (tlCumulative.checked ? " · cumulative view" : " · single-pass view (blue = picked, red = missed/skipped)");
    updateCompareLabel();
    updateAlignment();
    if (emitSelection && recordedRun) {
      const routesB = routesOf(compareRun);
      const idxB = clampTimelineIndex(compareIndex, routesB.length);
      state.events.emit("timeline.positionChanged", {
        runId: recordedRun.id,
        comparisonRunId: compareRun?.id,
        timelinePosition: timelineIndex,
        comparisonTimelinePosition: idxB >= 0 ? idxB : undefined,
      });
      state.select({
        runId: recordedRun.id,
        ...(compareRun ? { comparisonRunId: compareRun.id } : {}),
        telemetrySequence: summary.seq,
        ...(summary.pos !== undefined ? { tokenPosition: summary.pos } : {}),
      });
    }
  }

  function applyComparePositionB(): void {
    const routesB = routesOf(compareRun);
    const idx = clampTimelineIndex(compareIndex, routesB.length);
    compareIndex = idx < 0 ? 0 : idx;
    tlRangeB.disabled = routesB.length === 0;
    tlBPrev.disabled = routesB.length === 0 || compareIndex <= 0;
    tlBNext.disabled = routesB.length === 0 || compareIndex >= routesB.length - 1;
    tlRangeB.value = String(compareIndex);
    updateCompareLabel();
    state.events.emit("timeline.positionChanged", {
      runId: recordedRun?.id,
      comparisonRunId: compareRun?.id,
      timelinePosition: timelineIndex,
      comparisonTimelinePosition: compareIndex,
    });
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
      const routes = routesOf(run);
      tlRange.max = String(Math.max(0, routes.length - 1));
      tlRange.value = "0";
      const tel = run.telemetry;
      refreshLayerOptionsFor(dimsOf(run).layers);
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
      if (compareRun && compareRun.id === run.id) {
        compareRun = undefined;
        compareSelect.value = "";
      }
      drawRecorded();
      applyTimelinePosition(false);
    } catch (err) {
      metaEl.textContent = `could not load recorded run: ${(err as Error).message}`;
    }
  }

  async function loadCompareRun(runId: string): Promise<void> {
    if (!runId) {
      compareRun = undefined;
      drawRecorded();
      applyTimelinePosition(false);
      return;
    }
    try {
      const run = (await api.getRun(runId)) as unknown as RunDetailShape;
      compareRun = run;
      compareIndex = 0;
      const routesB = routesOf(run);
      tlRangeB.max = String(Math.max(0, routesB.length - 1));
      tlRangeB.value = "0";
      if (tlSync.checked) {
        compareIndex = indexAtFraction(
          indexFraction(timelineIndex, routesOf(recordedRun).length),
          routesB.length,
        );
        if (compareIndex < 0) compareIndex = 0;
        tlRangeB.value = String(compareIndex);
      }
      drawRecorded();
      applyTimelinePosition(false);
      if (recordedRun) {
        state.select({ runId: recordedRun.id, comparisonRunId: run.id });
      }
    } catch (err) {
      compareLabel.textContent = `could not load comparison run: ${(err as Error).message}`;
    }
  }

  async function loadRunOptions(): Promise<void> {
    try {
      const experiments = (await api.listExperiments()) as unknown as Array<{
        id: string;
        title: string;
        runs: Array<{ id: string; label?: string; status: string; telemetryQuality: string; simulated?: boolean }>;
      }>;
      const build = (select: HTMLSelectElement, placeholder: string) => {
        const current = select.value;
        select.replaceChildren();
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = placeholder;
        select.append(ph);
        let count = 0;
        for (const exp of experiments) {
          if (exp.runs.length === 0) continue;
          const group = document.createElement("optgroup");
          group.label = exp.title;
          for (const run of exp.runs) {
            const opt = document.createElement("option");
            opt.value = run.id;
            opt.textContent = `${run.label ?? run.id.slice(0, 8)} (${run.status}, telemetry: ${run.telemetryQuality}${run.simulated ? ", simulated" : ""})`;
            group.append(opt);
            count++;
          }
          select.append(group);
        }
        const wanted = current || state.selection.runId || "";
        if (wanted && [...select.options].some((o) => o.value === wanted)) {
          select.value = wanted;
        }
        return count;
      };
      const count = build(runSelect, "— select recorded run —");
      build(compareSelect, "— none —");
      if (count === 0) runHint.textContent = "No recorded runs yet — run an experiment first.";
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
        // A restart resets the upstream route ring: say so instead of showing
        // counters that silently jump back. Recorded runs are unaffected.
        const note = el("expert-boot-note");
        note.hidden = false;
        note.textContent =
          `engine restarted: boot ${String(lastBoot)} → ${String(snap.boot)} · live counters reset (recorded runs are unaffected)`;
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

  function reportRecordedCell(
    tag: string,
    run: RunDetailShape | undefined,
    index: number,
    dims: ReturnType<typeof recordedGridDims>,
    row: number,
    expert: number,
  ): void {
    const routes = routesOf(run);
    const idx = clampTimelineIndex(index, routes.length);
    if (idx < 0) return;
    const summary = summarizeRoute(routes[idx], idx);
    const key = `${row}:${expert}`;
    const share = summary.pickedShares.get(key);
    const cumCount = cumulativePickCounts(routes, idx + 1).counts.get(key) ?? 0;
    selectionEl.textContent =
      `${tag} layer row ${row} (model layer ${dims.layers[row]}), expert ${expert} — ` +
      (share !== undefined
        ? `picked in route seq ${summary.seq} (observed share ${share}‰${summary.missedCells.has(key) ? ", missed/skipped in that pass" : ""})`
        : `not picked in route seq ${summary.seq}`) +
      ` · cumulative picks up to here: ${cumCount}. Association within a window-correlated recording only.`;
    layerSelect.value = String(row);
    state.select({
      ...(run?.id ? { runId: run.id } : {}),
      layerId: dims.layers[row],
      expertId: expert,
      telemetrySequence: summary.seq,
    });
  }

  canvas.addEventListener("click", (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;

    if (source === "recorded") {
      const view = compareView();
      if (useCompare() && view === "side-by-side") {
        const halfW = canvas.width / 2;
        if (x < halfW) {
          const dims = dimsOf(recordedRun);
          const row = Math.min(dims.rows - 1, Math.floor((y / canvas.height) * dims.rows));
          const expert = Math.min(dims.experts - 1, Math.floor((x / halfW) * dims.experts));
          reportRecordedCell("Run A (left):", recordedRun, timelineIndex, dims, row, expert);
        } else {
          const dims = dimsOf(compareRun);
          const row = Math.min(dims.rows - 1, Math.floor((y / canvas.height) * dims.rows));
          const expert = Math.min(dims.experts - 1, Math.floor(((x - halfW) / halfW) * dims.experts));
          reportRecordedCell("Run B (right):", compareRun, compareIndex, dims, row, expert);
        }
        drawRecorded();
        return;
      }
      if (useCompare() && view === "difference") {
        const dimsA = dimsOf(recordedRun);
        const dimsB = dimsOf(compareRun);
        const sameGrid = dimsA.rows === dimsB.rows && dimsA.experts === dimsB.experts;
        if (sameGrid) {
          const routesA = routesOf(recordedRun);
          const routesB = routesOf(compareRun);
          const idxA = clampTimelineIndex(timelineIndex, routesA.length);
          const idxB = clampTimelineIndex(compareIndex, routesB.length);
          if (idxA < 0 || idxB < 0) return;
          const row = Math.min(dimsA.rows - 1, Math.floor((y / canvas.height) * dimsA.rows));
          const expert = Math.min(dimsA.experts - 1, Math.floor((x / canvas.width) * dimsA.experts));
          const key = `${row}:${expert}`;
          const cum = tlCumulative.checked;
          const setA = pickSetAt(routesA, idxA, cum);
          const setB = pickSetAt(routesB, idxB, cum);
          const sumA = summarizeRoute(routesA[idxA], idxA);
          const sumB = summarizeRoute(routesB[idxB], idxB);
          const cls = cum
            ? classifyCell(setA.has(key), setB.has(key), false, false)
            : classifyCell(setA.has(key), setB.has(key), sumA.missedCells.has(key), sumB.missedCells.has(key));
          selectionEl.textContent =
            `Difference map — layer row ${row} (model layer ${dimsA.layers[row]}), expert ${expert}: ` +
            `class “${cls}” at A seq ${routesA[idxA].seq} / B seq ${routesB[idxB].seq}` +
            `${cum ? " (cumulative sets)" : ""}. Classification of observed picks only — not causation.`;
          layerSelect.value = String(row);
          drawRecorded();
          state.select({
            runId: recordedRun?.id,
            comparisonRunId: compareRun?.id,
            layerId: dimsA.layers[row],
            expertId: expert,
            telemetrySequence: routesA[idxA].seq,
          });
          return;
        }
        // mismatched grids fall through to side-by-side handling below
        const dims = dimsOf(recordedRun);
        const row = Math.min(dims.rows - 1, Math.floor((y / canvas.height) * dims.rows));
        const expert = Math.min(dims.experts - 1, Math.floor((x / canvas.width) * dims.experts));
        reportRecordedCell("Run A:", recordedRun, timelineIndex, dims, row, expert);
        drawRecorded();
        return;
      }
      // single-run views (A, or B when view=b)
      const useB = useCompare() && compareView() === "b";
      const run = useB ? compareRun : recordedRun;
      const routes = routesOf(run);
      if (routes.length === 0) return;
      const dims = dimsOf(run);
      const row = Math.min(dims.rows - 1, Math.floor((y / canvas.height) * dims.rows));
      const expert = Math.min(dims.experts - 1, Math.floor((x / canvas.width) * dims.experts));
      reportRecordedCell(useB ? "Run B:" : "Run A:", run, useB ? compareIndex : timelineIndex, dims, row, expert);
      drawRecorded();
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
      let layers: number[] | undefined;
      if (source === "recorded") {
        layers = useCompare() && compareView() === "b" ? dimsOf(compareRun).layers : dimsOf(recordedRun).layers;
      } else {
        layers = snapshot?.layers;
      }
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
    alignDiv.hidden = !recorded;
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

  compareSelect.addEventListener("change", () => {
    void loadCompareRun(compareSelect.value);
  });

  compareViewSelect.addEventListener("change", () => {
    if (source === "recorded") {
      const dims =
        useCompare() && compareView() === "b" ? dimsOf(compareRun) : dimsOf(recordedRun);
      refreshLayerOptionsFor(dims.layers);
    }
    drawRecorded();
    updateCompareLabel();
  });

  tlSync.addEventListener("change", () => {
    applyTimelinePosition(false);
    applyComparePositionB();
    drawRecorded();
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

  alignToggle.addEventListener("change", () => {
    alignBody.hidden = !alignToggle.checked;
    if (alignToggle.checked) updateAlignment();
  });

  tlRangeB.addEventListener("input", () => {
    compareIndex = Number(tlRangeB.value);
    drawRecorded();
    applyComparePositionB();
  });
  tlBPrev.addEventListener("click", () => {
    compareIndex -= 1;
    drawRecorded();
    applyComparePositionB();
  });
  tlBNext.addEventListener("click", () => {
    compareIndex += 1;
    drawRecorded();
    applyComparePositionB();
  });

  // Shared selection: a run picked in the Experiments panel becomes the
  // timeline's run A (loaded immediately in recorded mode).
  state.events.on("run.selected", (event) => {
    const runId = (event.payload as { runId?: string } | undefined)?.runId;
    if (!runId) return;
    // Ignore our own echoes when this run is already A (scrubbing re-selects A).
    if (recordedRun?.id === runId && source === "recorded") return;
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
