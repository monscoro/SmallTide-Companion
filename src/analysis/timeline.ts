/**
 * Recorded-run timeline helpers (Startup §14, M4 slices 1–2).
 *
 * Pure functions over a run's normalized routes — the same data the
 * recorder persisted. They answer "what did routing look like at timeline
 * position i (and cumulatively up to i)?" without any live engine.
 *
 * Honesty constraints baked in:
 *  - A route is ONE observed decode pass. Its token text (when present) is
 *    the text FED INTO that pass, which predicts the following token —
 *    alignment to emitted output is approximate (window-only correlation).
 *  - Missing routes stay missing: positions are indexes into the collected
 *    route array, never interpolated filler.
 */

import type { NormalizedRoute } from "../contracts/telemetry.js";

export interface RouteSummary {
  index: number;
  seq: number;
  pos?: number;
  /** Decoded token text fed into this pass, when upstream exposed it. */
  tokenText?: string | null;
  totalPicks: number;
  missedPicks: number;
  distinctExperts: number;
  /** (layerRow, expert) → share in thousandths, for picked cells. */
  pickedShares: Map<string, number>;
  /** (layerRow, expert) keys whose pick was missed (skipped in that pass). */
  missedCells: Set<string>;
}

export function summarizeRoute(route: NormalizedRoute, index: number): RouteSummary {
  const pickedShares = new Map<string, number>();
  const missedCells = new Set<string>();
  const distinct = new Set<string>();
  for (const pick of route.picks) {
    const key = `${pick.layerRow}:${pick.expert}`;
    distinct.add(key);
    pickedShares.set(key, (pickedShares.get(key) ?? 0) + pick.sharePermille);
    if (pick.missed) missedCells.add(key);
  }
  return {
    index,
    seq: route.seq,
    pos: route.pos,
    tokenText: route.tokenText ?? null,
    totalPicks: route.picks.length,
    missedPicks: route.picks.filter((p) => p.missed).length,
    distinctExperts: distinct.size,
    pickedShares,
    missedCells,
  };
}

/**
 * Cumulative pick counts for routes[0..endExclusive). Used by the timeline's
 * "cumulative" view. Returns counts keyed `${layerRow}:${expert}` plus the
 * maximum count (for intensity scaling in the UI).
 */
export function cumulativePickCounts(
  routes: NormalizedRoute[],
  endExclusive: number,
): { counts: Map<string, number>; max: number } {
  const counts = new Map<string, number>();
  let max = 0;
  const end = Math.max(0, Math.min(endExclusive, routes.length));
  for (let i = 0; i < end; i++) {
    for (const pick of routes[i].picks) {
      const key = `${pick.layerRow}:${pick.expert}`;
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      if (next > max) max = next;
    }
  }
  return { counts, max: Math.max(1, max) };
}

/** Clamp a timeline position into [0, routes.length - 1]; -1 when empty. */
export function clampTimelineIndex(index: number, routeCount: number): number {
  if (routeCount <= 0) return -1;
  return Math.max(0, Math.min(Math.floor(index), routeCount - 1));
}

/** Grid dimensions for drawing a recorded run, derived from its snapshot. */
export function recordedGridDims(
  routes: NormalizedRoute[],
  latestSnapshot?: { layers?: number[]; expertsPerLayer?: number },
): { rows: number; experts: number; layers: number[] } {
  const layers = latestSnapshot?.layers ?? [];
  let rows = layers.length;
  let experts = latestSnapshot?.expertsPerLayer ?? 0;
  for (const route of routes) {
    for (const pick of route.picks) {
      rows = Math.max(rows, pick.layerRow + 1);
      experts = Math.max(experts, pick.expert + 1);
    }
  }
  const derivedLayers =
    layers.length > 0
      ? layers
      : Array.from({ length: rows }, (_, i) => {
          const pick = routes.flatMap((r) => r.picks).find((p) => p.layerRow === i);
          return pick?.layer ?? i;
        });
  return { rows, experts, layers: derivedLayers };
}

// ---------------------------------------------------------------------------
// M4 slice 2 — two-run comparison helpers (pure)
// ---------------------------------------------------------------------------

export type CellClass = "both" | "onlyA" | "onlyB" | "missed" | "none";

/**
 * Classify one grid cell for the difference map.
 * Missed precedence: a cell picked-but-missed (skipped) in the run(s) that
 * picked it renders as "missed" so the skip stays visible instead of
 * looking like a normal pick.
 */
export function classifyCell(
  inA: boolean,
  inB: boolean,
  missedA: boolean,
  missedB: boolean,
): CellClass {
  if (inA && inB) return missedA || missedB ? "missed" : "both";
  if (inA) return missedA ? "missed" : "onlyA";
  if (inB) return missedB ? "missed" : "onlyB";
  return "none";
}

/** Set of picked `${layerRow}:${expert}` keys at one position (or cumulatively). */
export function pickSetAt(
  routes: NormalizedRoute[],
  index: number,
  cumulative: boolean,
): Set<string> {
  const out = new Set<string>();
  if (routes.length === 0) return out;
  const idx = clampTimelineIndex(index, routes.length);
  const start = cumulative ? 0 : idx;
  for (let i = start; i <= idx; i++) {
    for (const pick of routes[i].picks) out.add(`${pick.layerRow}:${pick.expert}`);
  }
  return out;
}

/** Jaccard similarity of two cell sets; null when both are empty (unknown, not 0/1). */
export function jaccardSets(a: Set<string>, b: Set<string>): number | null {
  if (a.size === 0 && b.size === 0) return null;
  let inter = 0;
  for (const key of a) if (b.has(key)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : null;
}

/** Relative timeline position in [0, 1]; 0 for empty/single-route runs. */
export function indexFraction(index: number, routeCount: number): number {
  if (routeCount <= 1) return 0;
  return Math.max(0, Math.min(1, index / (routeCount - 1)));
}

/**
 * Output-alignment helpers (M4 slice 3).
 *
 * There is NO exact route↔output-token alignment upstream: routes are
 * window-correlated decode passes, a route's token is the text fed INTO the
 * pass (it predicts the following token), speculative rows are omitted,
 * and emitted text arrives without token ids. The only honest mapping from
 * a timeline position to output text is therefore *relative progress*:
 * route index fraction → output character fraction, with an uncertainty
 * band of roughly one route-step worth of characters. Anything sharper
 * would be fabrication (see ST-GAP-001/002).
 */

export interface OutputSegmentLike {
  kind: string;
  text: string;
}

export interface AssumedSegments {
  segments: OutputSegmentLike[];
  /** True when order was assumed (reasoning before content), not recorded. */
  assumedOrder: boolean;
}

/**
 * Segments for a run's output. Runs recorded with segment tracking keep the
 * true emission order; older runs fall back to reasoning-then-content,
 * explicitly flagged as assumed.
 */
export function segmentsForOutput(output: {
  content?: string;
  reasoning?: string;
  segments?: OutputSegmentLike[];
}): AssumedSegments {
  if (output.segments && output.segments.length > 0) {
    return { segments: output.segments, assumedOrder: false };
  }
  const segments: OutputSegmentLike[] = [];
  if (output.reasoning) segments.push({ kind: "reasoning", text: output.reasoning });
  if (output.content) segments.push({ kind: "content", text: output.content });
  return { segments, assumedOrder: true };
}

export interface OutputAlignment {
  /** Relative progress 0..1 across routes and across output characters. */
  fraction: number;
  /** Estimated global character offset into the joined output text. */
  globalChar: number;
  /** Total output characters across all segments. */
  totalChars: number;
  /** ± characters: roughly one route-step of output (the resolution limit). */
  uncertaintyChars: number;
  segmentIndex: number;
  kind: string;
  charInSegment: number;
}

/**
 * Map a timeline route index to an approximate output position.
 * Returns null when there is no output text or no routes to align.
 */
export function alignRouteToOutput(
  routeIndex: number,
  routeCount: number,
  segments: OutputSegmentLike[],
): OutputAlignment | null {
  const totalChars = segments.reduce((n, s) => n + s.text.length, 0);
  if (totalChars === 0 || routeCount <= 0) return null;
  const idx = clampTimelineIndex(routeIndex, routeCount);
  const fraction = indexFraction(idx, routeCount);
  const globalChar = Math.min(totalChars, Math.round(fraction * totalChars));
  const uncertaintyChars =
    routeCount > 1 ? Math.ceil(totalChars / (routeCount - 1)) : totalChars;
  let acc = 0;
  for (let i = 0; i < segments.length; i++) {
    const segLen = segments[i].text.length;
    if (globalChar < acc + segLen || i === segments.length - 1) {
      return {
        fraction,
        globalChar,
        totalChars,
        uncertaintyChars,
        segmentIndex: i,
        kind: segments[i].kind,
        charInSegment: Math.min(segLen, Math.max(0, globalChar - acc)),
      };
    }
    acc += segLen;
  }
  return null; // unreachable given totalChars > 0
}

/** Map a relative position onto another run's index range (sync-by-fraction). */
export function indexAtFraction(fraction: number, routeCount: number): number {
  if (routeCount <= 0) return -1;
  const f = Math.max(0, Math.min(1, fraction));
  return Math.round(f * (routeCount - 1));
}
