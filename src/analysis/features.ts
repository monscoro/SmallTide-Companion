/**
 * Routing feature extraction over RECORDED routes (Startup §15, M5 slice 1).
 *
 * Pure functions, offline, observations only. They feed routing-pattern
 * similarity (here) and the fitted PCA *Routing Pattern Space* (slice 2).
 *
 * Epistemics (binding, AGENTS.md):
 * - Inputs are the observed top-k picks of a run's collection window. The
 *   router distribution is truncated upstream, run↔telemetry correlation is
 *   window-only, so every number here is "observed in this window", never a
 *   property of the model in general.
 * - A routing share is NOT a semantic contribution and an activated expert
 *   is NOT responsible for a concept.
 * - An expert with no pick in the recorded routes has an *observed* share of
 *   0 in that window. That is a real observation only when the window is
 *   complete; `windowComplete` says whether we can claim that (null = not
 *   known). With nothing recorded at all, features are null — not zero.
 */

import type { NormalizedRoute, ObservationQuality } from "../contracts/telemetry.js";
import { observedRoutingEntropy } from "./routing.js";

export interface RoutingFeatureInput {
  routes: NormalizedRoute[];
  /** Grid as reported by the upstream snapshot; undefined = not reported. */
  expertsPerLayer?: number;
  quality?: ObservationQuality;
  gapsDetected?: number;
  /** Maximum number of co-occurrence pairs returned (default 50). */
  coOccurrenceLimit?: number;
}

export interface LayerExpertStat {
  layerRow: number;
  expert: number;
  /** Number of passes (routes) in which the expert was picked in this layer. */
  picks: number;
  /** Of those, picks that were missed (not resident, not rescued). */
  missed: number;
  /**
   * Mean routing mass per pass: Σ sharePermille/1000 over the routes that
   * have picks in this layer, divided by that number of routes. With the
   * verified upstream (top-k weights normalised to 1000‰) the shares of a
   * layer therefore sum to ≈ 1.
   */
  share: number;
}

export interface LayerFeatures {
  layerRow: number;
  /** Model layer index when the picks carried it; otherwise undefined. */
  layer?: number;
  /** Routes that have at least one pick in this layer. */
  routes: number;
  picks: number;
  missedPicks: number;
  distinctExperts: number;
  /** distinctExperts / expertsPerLayer; null when the grid is not reported. */
  coverage: number | null;
  /** Sum of the experts' shares in this layer (≈ 1 for normalised top-k). */
  shareTotal: number;
  /** Shannon entropy (bits) of the layer's observed share distribution. */
  entropyBits: number;
}

export interface ExpertPairStat {
  layerRow: number;
  expertA: number;
  expertB: number;
  /** Passes in which both experts were picked in this layer. */
  together: number;
  /** Passes in which A (resp. B) was picked in this layer. */
  pickedA: number;
  pickedB: number;
  /** together / |A ∪ B| over passes of this layer. */
  jaccard: number;
}

export interface RoutingFeatures {
  routeCount: number;
  totalPicks: number;
  missedPicks: number;
  /** missedPicks / totalPicks; null when nothing was recorded. */
  missedPickFraction: number | null;
  layerRows: number;
  expertsPerLayer: number | null;
  /** (layer, expert) cells with at least one pick. */
  distinctCells: number;
  /** distinctCells / (layerRows × expertsPerLayer); null if grid unknown. */
  gridCoverage: number | null;
  meanLayerEntropyBits: number | null;
  /** Entropy of the observed pick distribution (see routing.ts). */
  observedEntropy: ReturnType<typeof observedRoutingEntropy>;
  perLayer: LayerFeatures[];
  /** Sorted by layerRow, then expert. */
  cells: LayerExpertStat[];
  /** Top pairs by `together` (desc), deterministic tie-break. */
  coOccurrence: ExpertPairStat[];
  /** true: observed and gap-free window · false: gaps/partial · null: not stated. */
  windowComplete: boolean | null;
  /** True when no routing observations were recorded (all metrics null). */
  empty: boolean;
  notes: string[];
}

export interface RoutingGrid {
  layerRows: number;
  expertsPerLayer: number;
}

const DEFAULT_CO_OCCURRENCE_LIMIT = 50;

// Integer keys avoid a string allocation per pick. Valid for grids up to
// 65 535 × 65 535; `checkIndex` rejects anything outside instead of colliding.
const INDEX_LIMIT = 65_536;
function checkIndex(layerRow: number, expert: number): void {
  if (!Number.isInteger(layerRow) || !Number.isInteger(expert) || layerRow < 0 || expert < 0 || layerRow >= INDEX_LIMIT || expert >= INDEX_LIMIT) {
    throw new RangeError(`Routing indices out of range (layer ${layerRow}, expert ${expert})`);
  }
}
const cellKey = (layerRow: number, expert: number): number => layerRow * INDEX_LIMIT + expert;
const pairKey = (layerRow: number, a: number, b: number): number =>
  (layerRow * INDEX_LIMIT + a) * INDEX_LIMIT + b;

type Cell = { picks: number; missed: number; permille: number };
interface LayerAgg {
  layer?: number;
  routes: Set<number>;
  picks: number;
  missed: number;
  experts: Set<number>;
}

export function extractRoutingFeatures(input: RoutingFeatureInput): RoutingFeatures {
  const routes = input.routes;
  const limit = input.coOccurrenceLimit ?? DEFAULT_CO_OCCURRENCE_LIMIT;
  const E = input.expertsPerLayer;
  const notes = [
    "Observed top-k routing in the recorded window only (the router distribution is truncated upstream). A routing share is not a semantic contribution.",
    "Run↔telemetry correlation is window-only (no upstream request id).",
  ];

  const cells = new Map<number, Cell>();
  const layerAgg = new Map<number, LayerAgg>();
  // layer → "a,b" (a < b) → passes together ; layer → expert → passes picked
  const together = new Map<number, number>();
  const pickedInLayer = new Map<number, number>();
  let totalPicks = 0;
  let missedPicks = 0;

  routes.forEach((route, routeIndex) => {
    const byLayer = new Map<number, number[]>();
    for (const pick of route.picks) {
      const { layerRow, expert } = pick;
      checkIndex(layerRow, expert);
      const key = cellKey(layerRow, expert);
      const cell = cells.get(key) ?? { picks: 0, missed: 0, permille: 0 };
      cell.picks++;
      cell.permille += pick.sharePermille;
      if (pick.missed) {
        cell.missed++;
        missedPicks++;
      }
      cells.set(key, cell);
      totalPicks++;

      let agg = layerAgg.get(layerRow);
      if (!agg) {
        agg = { routes: new Set(), picks: 0, missed: 0, experts: new Set() };
        layerAgg.set(layerRow, agg);
      }
      agg.routes.add(routeIndex);
      agg.picks++;
      if (pick.missed) agg.missed++;
      agg.experts.add(expert);
      if (agg.layer === undefined && pick.layer !== undefined) agg.layer = pick.layer;

      let list = byLayer.get(layerRow);
      if (!list) {
        list = [];
        byLayer.set(layerRow, list);
      }
      list.push(expert);
    }
    for (const [layerRow, experts] of byLayer) {
      const unique = [...new Set(experts)].sort((a, b) => a - b);
      for (const e of unique) {
        const k = cellKey(layerRow, e);
        pickedInLayer.set(k, (pickedInLayer.get(k) ?? 0) + 1);
      }
      for (let i = 0; i < unique.length; i++) {
        for (let j = i + 1; j < unique.length; j++) {
          const pk = pairKey(layerRow, unique[i], unique[j]);
          together.set(pk, (together.get(pk) ?? 0) + 1);
        }
      }
    }
  });

  const quality = input.quality;
  const gaps = input.gapsDetected ?? 0;
  const windowComplete = quality === undefined ? null : quality === "observed" && gaps === 0;
  if (windowComplete === false) {
    notes.push(
      `Window incomplete (quality: ${quality}, gaps detected: ${gaps}) — parts of the run were not observed; unobserved experts are not proven absent.`,
    );
  } else if (windowComplete === null) {
    notes.push("Observation quality was not supplied — completeness of the window is unknown.");
  }

  if (routes.length === 0 || totalPicks === 0) {
    return {
      routeCount: routes.length,
      totalPicks,
      missedPicks,
      missedPickFraction: null,
      layerRows: 0,
      expertsPerLayer: E ?? null,
      distinctCells: 0,
      gridCoverage: null,
      meanLayerEntropyBits: null,
      observedEntropy: observedRoutingEntropy(routes),
      perLayer: [],
      cells: [],
      coOccurrence: [],
      windowComplete,
      empty: true,
      notes: [...notes, "No routing observations recorded; routing features are unknown, not zero."],
    };
  }

  const cellList: LayerExpertStat[] = [...cells.entries()]
    .map(([key, c]) => {
      const layerRow = Math.floor(key / INDEX_LIMIT);
      const layerRoutes = layerAgg.get(layerRow)?.routes.size ?? 1;
      return {
        layerRow,
        expert: key % INDEX_LIMIT,
        picks: c.picks,
        missed: c.missed,
        share: c.permille / 1000 / layerRoutes,
      };
    })
    // Numeric cell keys already sort by (layerRow, expert).
    .sort((a, b) => a.layerRow - b.layerRow || a.expert - b.expert);

  const perLayer: LayerFeatures[] = [...layerAgg.entries()]
    .sort(([a], [b]) => a - b)
    .map(([layerRow, agg]) => {
      const shareOf = (expert: number): number =>
        (cells.get(cellKey(layerRow, expert))?.permille ?? 0) / 1000 / agg.routes.size;
      const shares = [...agg.experts].map(shareOf);
      const shareTotal = shares.reduce((n, s) => n + s, 0);
      // Entropy of the layer's normalised observed share distribution.
      let entropy = 0;
      for (const s of shares) {
        const p = shareTotal > 0 ? s / shareTotal : 0;
        if (p > 0) entropy -= p * Math.log2(p);
      }
      return {
        ...(agg.layer !== undefined ? { layer: agg.layer } : {}),
        layerRow,
        routes: agg.routes.size,
        picks: agg.picks,
        missedPicks: agg.missed,
        distinctExperts: agg.experts.size,
        coverage: E ? agg.experts.size / E : null,
        shareTotal,
        entropyBits: entropy,
      };
    });

  const coOccurrence: ExpertPairStat[] = [...together.entries()]
    .map(([key, count]) => {
      const layerRow = Math.floor(key / (INDEX_LIMIT * INDEX_LIMIT));
      const a = Math.floor(key / INDEX_LIMIT) % INDEX_LIMIT;
      const b = key % INDEX_LIMIT;
      const pickedA = pickedInLayer.get(cellKey(layerRow, a)) ?? 0;
      const pickedB = pickedInLayer.get(cellKey(layerRow, b)) ?? 0;
      const union = pickedA + pickedB - count;
      return { layerRow, expertA: a, expertB: b, together: count, pickedA, pickedB, jaccard: union > 0 ? count / union : 0 };
    })
    .sort(
      (x, y) =>
        y.together - x.together || x.layerRow - y.layerRow || x.expertA - y.expertA || x.expertB - y.expertB,
    )
    .slice(0, Math.max(0, limit));

  return {
    routeCount: routes.length,
    totalPicks,
    missedPicks,
    missedPickFraction: totalPicks > 0 ? missedPicks / totalPicks : null,
    layerRows: perLayer.length,
    expertsPerLayer: E ?? null,
    distinctCells: cellList.length,
    gridCoverage: E ? cellList.length / (perLayer.length * E) : null,
    meanLayerEntropyBits:
      perLayer.length > 0 ? perLayer.reduce((n, l) => n + l.entropyBits, 0) / perLayer.length : null,
    observedEntropy: observedRoutingEntropy(routes),
    perLayer,
    cells: cellList,
    coOccurrence,
    windowComplete,
    empty: false,
    notes,
  };
}

/**
 * Dense row-major share vector (index = layerRow × expertsPerLayer + expert)
 * over a common grid — the input of the shared PCA fit (slice 2). Experts
 * without a pick contribute their observed share 0. Throws on a grid that
 * does not contain every observed cell rather than dropping data silently.
 */
export function routingVector(features: RoutingFeatures, grid: RoutingGrid): Float64Array {
  if (!Number.isInteger(grid.layerRows) || !Number.isInteger(grid.expertsPerLayer)) {
    throw new Error("Routing grid must consist of integers");
  }
  if (grid.layerRows <= 0 || grid.expertsPerLayer <= 0) {
    throw new Error("Routing grid must be positive");
  }
  const vector = new Float64Array(grid.layerRows * grid.expertsPerLayer);
  for (const cell of features.cells) {
    if (cell.layerRow >= grid.layerRows || cell.expert >= grid.expertsPerLayer) {
      throw new RangeError(
        `Observed cell (layer ${cell.layerRow}, expert ${cell.expert}) lies outside the ${grid.layerRows}×${grid.expertsPerLayer} grid`,
      );
    }
    vector[cell.layerRow * grid.expertsPerLayer + cell.expert] = cell.share;
  }
  return vector;
}

export interface RoutingSimilarity {
  /**
   * Cosine over the union of observed (layer, expert) shares. Dominated by
   * heavily shared cells (experts routed in nearly every pass), so it stays
   * close to 1 even for runs whose outputs differ — read it next to the
   * per-layer distance and Jaccard, not alone.
   */
  cosine: number | null;
  /**
   * Mean per-layer total-variation distance in [0, 1]: for every layer seen
   * in either run, ½ Σ |shareA − shareB|, averaged over those layers.
   * 0 = identical observed shares, 1 = no observed share in common.
   */
  meanLayerTotalVariation: number | null;
  /** Mean Jaccard of the observed expert sets, over layers seen in both runs. */
  meanLayerJaccard: number | null;
  /** Jaccard over the union of (layer, expert) cells. */
  overallJaccard: number | null;
  layersCompared: number;
  note: string;
}

/**
 * Similarity of two runs' observed routing patterns (shares and expert
 * sets). Both cell lists are sorted by (layerRow, expert), so the shares are
 * joined by a merge instead of a per-cell lookup table.
 */
export function routingSimilarity(a: RoutingFeatures, b: RoutingFeatures): RoutingSimilarity {
  const note =
    "Similarity of observed routing windows. Association only — later routing differences may be effects of earlier output divergence, not its cause.";
  if (a.empty || b.empty) {
    return {
      cosine: null,
      meanLayerTotalVariation: null,
      meanLayerJaccard: null,
      overallJaccard: null,
      layersCompared: 0,
      note: `${note} At least one run has no recorded routing observations.`,
    };
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  let l1 = 0;
  let i = 0;
  let j = 0;
  let sharedCells = 0;
  while (i < a.cells.length && j < b.cells.length) {
    const ca = a.cells[i];
    const cb = b.cells[j];
    const ord = ca.layerRow - cb.layerRow || ca.expert - cb.expert;
    if (ord < 0) {
      normA += ca.share * ca.share;
      l1 += ca.share;
      i++;
    } else if (ord > 0) {
      normB += cb.share * cb.share;
      l1 += cb.share;
      j++;
    } else {
      normA += ca.share * ca.share;
      normB += cb.share * cb.share;
      dot += ca.share * cb.share;
      l1 += Math.abs(ca.share - cb.share);
      sharedCells++;
      i++;
      j++;
    }
  }
  for (; i < a.cells.length; i++) {
    normA += a.cells[i].share * a.cells[i].share;
    l1 += a.cells[i].share;
  }
  for (; j < b.cells.length; j++) {
    normB += b.cells[j].share * b.cells[j].share;
    l1 += b.cells[j].share;
  }

  // Layers seen in either run (for the mean distance) and in both (for Jaccard).
  const expertsA = layerExpertSets(a.cells);
  const expertsB = layerExpertSets(b.cells);
  const layersInUnion = new Set([...expertsA.keys(), ...expertsB.keys()]);
  const jaccards: number[] = [];
  for (const [layerRow, ea] of expertsA) {
    const eb = expertsB.get(layerRow);
    if (!eb || eb.size === 0) continue;
    let inter = 0;
    for (const x of ea) if (eb.has(x)) inter++;
    jaccards.push(inter / (ea.size + eb.size - inter));
  }
  const sizeA = a.cells.length;
  const sizeB = b.cells.length;
  const overall = sizeA + sizeB > 0 ? sharedCells / (sizeA + sizeB - sharedCells) : null;
  return {
    cosine: normA > 0 && normB > 0 ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : null,
    meanLayerTotalVariation: l1 / 2 / Math.max(1, layersInUnion.size),
    meanLayerJaccard: jaccards.length > 0 ? jaccards.reduce((x, y) => x + y, 0) / jaccards.length : null,
    overallJaccard: overall,
    layersCompared: jaccards.length,
    note,
  };
}

function layerExpertSets(cells: LayerExpertStat[]): Map<number, Set<number>> {
  const sets = new Map<number, Set<number>>();
  for (const c of cells) {
    let s = sets.get(c.layerRow);
    if (!s) sets.set(c.layerRow, (s = new Set()));
    s.add(c.expert);
  }
  return sets;
}
