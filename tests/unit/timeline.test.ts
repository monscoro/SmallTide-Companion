import { describe, expect, it } from "vitest";
import {
  clampTimelineIndex,
  cumulativePickCounts,
  recordedGridDims,
  summarizeRoute,
} from "../../src/analysis/timeline.js";
import type { NormalizedRoute } from "../../src/contracts/telemetry.js";

function route(seq: number, picks: NormalizedRoute["picks"], tokenText: string | null = " x"): NormalizedRoute {
  return { seq, pos: seq * 10, tokenText, k: 2, picks };
}

const routes: NormalizedRoute[] = [
  route(11, [
    { layerRow: 0, layer: 0, expert: 3, sharePermille: 600, missed: false },
    { layerRow: 0, layer: 0, expert: 7, sharePermille: 400, missed: true },
    { layerRow: 1, layer: 2, expert: 3, sharePermille: 900, missed: false },
  ]),
  route(12, [
    { layerRow: 0, layer: 0, expert: 3, sharePermille: 500, missed: false },
    { layerRow: 1, layer: 2, expert: 9, sharePermille: 500, missed: false },
  ], null),
];

describe("summarizeRoute", () => {
  it("counts picks, misses and distinct cells honestly", () => {
    const s = summarizeRoute(routes[0], 0);
    expect(s.seq).toBe(11);
    expect(s.pos).toBe(110);
    expect(s.tokenText).toBe(" x");
    expect(s.totalPicks).toBe(3);
    expect(s.missedPicks).toBe(1);
    expect(s.distinctExperts).toBe(3);
    expect(s.pickedShares.get("0:3")).toBe(600);
    expect(s.missedCells.has("0:7")).toBe(true);
  });

  it("keeps missing token text as null (not invented)", () => {
    expect(summarizeRoute(routes[1], 1).tokenText).toBeNull();
  });
});

describe("cumulativePickCounts", () => {
  it("accumulates strictly up to the exclusive end", () => {
    expect(cumulativePickCounts(routes, 0).counts.size).toBe(0);
    const one = cumulativePickCounts(routes, 1);
    expect(one.counts.get("0:3")).toBe(1);
    const both = cumulativePickCounts(routes, 2);
    expect(both.counts.get("0:3")).toBe(2);
    expect(both.max).toBe(2);
  });

  it("clamps out-of-range ends", () => {
    expect(cumulativePickCounts(routes, 999).counts.get("1:9")).toBe(1);
    expect(cumulativePickCounts(routes, -5).counts.size).toBe(0);
  });
});

describe("clampTimelineIndex / recordedGridDims", () => {
  it("clamps into bounds and reports -1 for empty runs", () => {
    expect(clampTimelineIndex(5, 2)).toBe(1);
    expect(clampTimelineIndex(-3, 2)).toBe(0);
    expect(clampTimelineIndex(0, 0)).toBe(-1);
  });

  it("derives grid dims from snapshot or from picks", () => {
    const fromPicks = recordedGridDims(routes);
    expect(fromPicks.rows).toBe(2);
    expect(fromPicks.experts).toBe(10);
    expect(fromPicks.layers).toEqual([0, 2]);
    const fromSnap = recordedGridDims(routes, { layers: [0, 2, 4], expertsPerLayer: 256 });
    expect(fromSnap.rows).toBe(3);
    expect(fromSnap.experts).toBe(256);
  });
});
