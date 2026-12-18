import { describe, expect, it } from "vitest";
import {
  classifyCell,
  indexAtFraction,
  indexFraction,
  jaccardSets,
  pickSetAt,
} from "../../src/analysis/timeline.js";
import type { NormalizedRoute } from "../../src/contracts/telemetry.js";

function route(seq: number, experts: number[], missedExpert?: number): NormalizedRoute {
  return {
    seq,
    pos: seq,
    tokenText: null,
    k: experts.length,
    picks: experts.map((expert) => ({
      layerRow: 0,
      layer: 0,
      expert,
      sharePermille: 500,
      missed: expert === missedExpert,
    })),
  };
}

describe("classifyCell (difference map)", () => {
  it("classifies both / onlyA / onlyB / none", () => {
    expect(classifyCell(true, true, false, false)).toBe("both");
    expect(classifyCell(true, false, false, false)).toBe("onlyA");
    expect(classifyCell(false, true, false, false)).toBe("onlyB");
    expect(classifyCell(false, false, false, false)).toBe("none");
  });

  it("missed picks stay visible instead of looking normal", () => {
    expect(classifyCell(true, false, true, false)).toBe("missed");
    expect(classifyCell(false, true, false, true)).toBe("missed");
    expect(classifyCell(true, true, true, false)).toBe("missed");
  });
});

describe("pickSetAt + jaccardSets", () => {
  const a = [route(1, [1, 2]), route(2, [3])];
  const b = [route(1, [2, 4])];

  it("single-position sets", () => {
    expect(pickSetAt(a, 0, false)).toEqual(new Set(["0:1", "0:2"]));
    expect(pickSetAt(a, 1, false)).toEqual(new Set(["0:3"]));
  });

  it("cumulative sets accumulate up to the position", () => {
    expect(pickSetAt(a, 1, true)).toEqual(new Set(["0:1", "0:2", "0:3"]));
  });

  it("jaccard: partial overlap, identical, and empty-vs-empty unknown", () => {
    expect(jaccardSets(pickSetAt(a, 0, false), pickSetAt(b, 0, false))).toBeCloseTo(1 / 3);
    expect(jaccardSets(new Set(["x"]), new Set(["x"]))).toBe(1);
    expect(jaccardSets(new Set(), new Set())).toBeNull();
    expect(jaccardSets(new Set(), new Set(["x"]))).toBe(0);
  });
});

describe("relative sync mapping", () => {
  it("maps fractions across different run lengths", () => {
    expect(indexFraction(0, 11)).toBe(0);
    expect(indexFraction(10, 11)).toBe(1);
    expect(indexFraction(5, 11)).toBe(0.5);
    expect(indexAtFraction(0.5, 21)).toBe(10);
    expect(indexAtFraction(1, 21)).toBe(20);
    expect(indexAtFraction(0, 21)).toBe(0);
  });

  it("round-trips and clamps safely", () => {
    const bIdx = indexAtFraction(indexFraction(37, 263), 131);
    expect(bIdx).toBeGreaterThan(15);
    expect(bIdx).toBeLessThan(20);
    expect(indexAtFraction(2, 10)).toBe(9);
    expect(indexAtFraction(-1, 10)).toBe(0);
    expect(indexAtFraction(0.5, 0)).toBe(-1);
    expect(indexFraction(3, 1)).toBe(0);
  });
});
