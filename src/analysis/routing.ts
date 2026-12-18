/**
 * Routing analysis over RECORDED routes (Startup §15.2). Everything here is
 * computed from observations only, offline, after the fact. Shares are the
 * truncated top-k routing weights upstream exposes — never presented as a
 * full-router distribution or as semantic "contribution" percentages.
 */

import type { NormalizedRoute } from "../contracts/telemetry.js";

/** expert -> observed pick count, per layer row. */
export function expertFrequencyByLayer(
  routes: NormalizedRoute[],
): Map<number, Map<number, number>> {
  const out = new Map<number, Map<number, number>>();
  for (const route of routes) {
    for (const pick of route.picks) {
      let perLayer = out.get(pick.layerRow);
      if (!perLayer) {
        perLayer = new Map();
        out.set(pick.layerRow, perLayer);
      }
      perLayer.set(pick.expert, (perLayer.get(pick.expert) ?? 0) + 1);
    }
  }
  return out;
}

export interface RoutingOverlap {
  /** Mean per-layer Jaccard of observed expert sets (layers in both runs). */
  meanLayerJaccard: number | null;
  /** Jaccard over the union of (layerRow, expert) pairs. */
  overallJaccard: number | null;
  layersCompared: number;
  note: string;
}

export function routingOverlap(
  routesA: NormalizedRoute[],
  routesB: NormalizedRoute[],
): RoutingOverlap {
  const freqA = expertFrequencyByLayer(routesA);
  const freqB = expertFrequencyByLayer(routesB);
  const pairSet = (freq: Map<number, Map<number, number>>) => {
    const s = new Set<string>();
    for (const [layer, experts] of freq) {
      for (const expert of experts.keys()) s.add(`${layer}:${expert}`);
    }
    return s;
  };
  const setA = pairSet(freqA);
  const setB = pairSet(freqB);
  let overall: number | null = null;
  if (setA.size + setB.size > 0) {
    let inter = 0;
    for (const x of setA) if (setB.has(x)) inter++;
    overall = inter / (setA.size + setB.size - inter);
  }
  const jaccards: number[] = [];
  for (const [layer, expertsA] of freqA) {
    const expertsB = freqB.get(layer);
    if (!expertsB) continue;
    let inter = 0;
    for (const e of expertsA.keys()) if (expertsB.has(e)) inter++;
    const union = expertsA.size + expertsB.size - inter;
    if (union > 0) jaccards.push(inter / union);
  }
  return {
    meanLayerJaccard:
      jaccards.length > 0 ? jaccards.reduce((a, b) => a + b, 0) / jaccards.length : null,
    overallJaccard: overall,
    layersCompared: jaccards.length,
    note: "Observed top-k expert sets only; missing observations and different sequence lengths affect overlap. Association, not causation.",
  };
}

export interface ObservedEntropy {
  bits: number | null;
  distinctExperts: number;
  totalPicks: number;
  note: string;
}

/** Entropy of the OBSERVED pick distribution (top-k truncated upstream). */
export function observedRoutingEntropy(routes: NormalizedRoute[]): ObservedEntropy {
  const counts = new Map<string, number>();
  let total = 0;
  for (const route of routes) {
    for (const pick of route.picks) {
      const key = `${pick.layerRow}:${pick.expert}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
  }
  if (total === 0) {
    return {
      bits: null,
      distinctExperts: 0,
      totalPicks: 0,
      note: "No routing observations recorded; entropy is unknown, not zero.",
    };
  }
  let bits = 0;
  for (const c of counts.values()) {
    const p = c / total;
    bits -= p * Math.log2(p);
  }
  return {
    bits,
    distinctExperts: counts.size,
    totalPicks: total,
    note: "Entropy of observed top-k picks only — NOT full-router entropy (router distribution is truncated upstream).",
  };
}
