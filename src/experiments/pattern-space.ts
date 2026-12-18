/**
 * Routing Pattern Space: fit once over an experiment's recorded runs, then
 * project later runs into the same space (Startup §22, M5 slice 2).
 *
 * Every vector is a dense layer×expert share vector over ONE common grid, so
 * runs recorded on different grids are excluded with a stated reason instead
 * of being silently compared. Only completed runs with usable routing enter
 * the fit; a partial window is included but flagged in the note.
 */

import type { ExperimentRun, PatternSpaceFit } from "../contracts/experiment.js";
import { extractRoutingFeatures, routingVector, type RoutingFeatures } from "../analysis/features.js";
import { fitPca, projectPca, type PcaFit } from "../analysis/pca.js";

export const PATTERN_SPACE_NOTE =
  "Centered PCA over observed routing-share vectors (layer×expert, top-k window). Axes are linear combinations of observed shares, not interpretable semantic directions; this is NOT the model's latent space, and distances are not semantic distances. Run↔telemetry correlation is window-only — associations, not causes.";

export interface PatternSpaceGrid {
  layerRows: number;
  expertsPerLayer: number;
}

export interface ExcludedRun {
  runId: string;
  label?: string;
  reason: string;
}

export type PatternSpaceBuild =
  | {
      ok: true;
      grid: PatternSpaceGrid;
      runIds: string[];
      excluded: ExcludedRun[];
      pca: PcaFit;
      points: { runId: string; scores: number[] }[];
      note: string;
    }
  | { ok: false; error: string };

function featuresOf(run: ExperimentRun): RoutingFeatures {
  const telemetry = run.telemetry;
  return extractRoutingFeatures({
    routes: telemetry?.routes ?? [],
    expertsPerLayer: telemetry?.latestSnapshot?.expertsPerLayer,
    quality: telemetry?.quality,
    gapsDetected: telemetry?.gapsDetected,
  });
}

function reasonToSkip(run: ExperimentRun, features: RoutingFeatures): string | undefined {
  if (run.status !== "completed") return `run status: ${run.status}`;
  if (features.empty) return "no recorded routing observations";
  if (!features.expertsPerLayer) return "grid unknown (no telemetry snapshot with experts_per_layer)";
  return undefined;
}

/**
 * Fits a common projection over an experiment's runs.
 * `components` is capped by the data rank (d and n − 1).
 */
export function buildPatternSpace(runs: ExperimentRun[], components = 3): PatternSpaceBuild {
  const excluded: ExcludedRun[] = [];
  const usable: { run: ExperimentRun; features: RoutingFeatures }[] = [];
  for (const run of runs) {
    const features = featuresOf(run);
    const reason = reasonToSkip(run, features);
    if (reason) {
      excluded.push({ runId: run.id, ...(run.label ? { label: run.label } : {}), reason });
    } else {
      usable.push({ run, features });
    }
  }
  if (usable.length < 2) {
    return {
      ok: false,
      error:
        usable.length === 0
          ? "No completed runs with recorded routing observations yet."
          : "Pattern space needs at least two completed runs with recorded routing (have 1).",
    };
  }

  // One common grid: the engine's expert count must agree; the row count is the
  // maximum seen so no run's observed cells are dropped.
  const expertsPerLayer = usable[0].features.expertsPerLayer!;
  const agreeing: typeof usable = [];
  for (const item of usable) {
    if (item.features.expertsPerLayer !== expertsPerLayer) {
      excluded.push({
        runId: item.run.id,
        ...(item.run.label ? { label: item.run.label } : {}),
        reason: `grid differs: ${item.features.layerRows}×${String(item.features.expertsPerLayer)} vs ${String(usable[0].features.layerRows)}×${expertsPerLayer}`,
      });
    } else {
      agreeing.push(item);
    }
  }
  if (agreeing.length < 2) {
    return { ok: false, error: "Fewer than two runs share the same routing grid." };
  }
  const grid: PatternSpaceGrid = {
    layerRows: Math.max(...agreeing.map((i) => i.features.layerRows)),
    expertsPerLayer,
  };

  const vectors: Float64Array[] = [];
  const runIds: string[] = [];
  for (const { run, features } of agreeing) {
    try {
      vectors.push(routingVector(features, grid));
      runIds.push(run.id);
    } catch (err) {
      excluded.push({
        runId: run.id,
        ...(run.label ? { label: run.label } : {}),
        reason: `cannot project onto the common grid: ${(err as Error).message}`,
      });
    }
  }
  if (vectors.length < 2) {
    return { ok: false, error: "Fewer than two runs could be projected onto the common grid." };
  }

  const pca = fitPca(vectors, components);
  const points = vectors.map((v, i) => ({ runId: runIds[i], scores: projectPca(pca, v) }));
  const partial = agreeing.filter(({ features, run }) => runIds.includes(run.id) && features.windowComplete !== true);
  const note =
    PATTERN_SPACE_NOTE +
    (partial.length > 0
      ? ` Note: ${partial.length} fitted run(s) had an incomplete observation window (gaps) or unknown quality; their shares are partial.`
      : "");
  return { ok: true, grid, runIds, excluded, pca, points, note };
}

/** Rebuild the projection from a persisted fit (axes and mean are stored). */
export function pcaFromStoredFit(fit: PatternSpaceFit): PcaFit {
  const d = fit.grid.layerRows * fit.grid.expertsPerLayer;
  if (fit.mean.length !== d || fit.axes.some((a) => a.length !== d)) {
    throw new Error("stored fit does not match its grid");
  }
  return {
    n: fit.runIds.length,
    d,
    mean: Float64Array.from(fit.mean),
    axes: fit.axes.map((a) => Float64Array.from(a)),
    eigenvalues: [...fit.eigenvalues],
    explainedVarianceRatio: [...fit.explainedVarianceRatio],
  };
}

/** Projects one run into a persisted fit, or explains why it does not fit. */
export function projectRunIntoFit(
  fit: PatternSpaceFit,
  run: ExperimentRun,
): { scores: number[] } | { reason: string } {
  const features = featuresOf(run);
  if (features.empty) return { reason: "no recorded routing observations" };
  try {
    const vector = routingVector(features, fit.grid);
    const pca = pcaFromStoredFit(fit);
    return { scores: pca.axes.length > 0 ? projectPca(pca, vector) : [] };
  } catch (err) {
    return { reason: `outside the fitted grid: ${(err as Error).message}` };
  }
}

/** Assembles the persisted fit record from a successful build. */
export function toPatternSpaceFit(
  id: string,
  experimentId: string,
  createdAt: string,
  schemaVersion: number,
  build: Extract<PatternSpaceBuild, { ok: true }>,
): PatternSpaceFit {
  return {
    schemaVersion,
    id,
    experimentId,
    createdAt,
    grid: build.grid,
    runIds: build.runIds,
    excluded: build.excluded,
    components: build.pca.axes.length,
    eigenvalues: build.pca.eigenvalues.map((v) => round(v)),
    explainedVarianceRatio: build.pca.explainedVarianceRatio.map((v) => round(v)),
    mean: Array.from(build.pca.mean, round),
    axes: build.pca.axes.map((axis) => Array.from(axis, round)),
    note: build.note,
  };
}

/** 9 decimals: far below any meaningful share resolution, keeps store growth bounded. */
function round(v: number): number {
  return Math.round(v * 1e9) / 1e9;
}
