/**
 * Recorded-run timeline helpers (Startup §14, M4 slice 1).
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
