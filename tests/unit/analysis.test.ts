import { describe, expect, it } from "vitest";
import { observedRoutingEntropy, routingOverlap } from "../../src/analysis/routing.js";
import { compareTexts, firstDivergence } from "../../src/analysis/variance.js";
import type { NormalizedRoute } from "../../src/contracts/telemetry.js";

describe("compareTexts", () => {
  it("identical texts score 1 everywhere", () => {
    const m = compareTexts("hello world", "hello world");
    expect(m.editSimilarity).toBe(1);
    expect(m.tokenJaccard).toBe(1);
    expect(m.firstDivergenceChar).toBe(-1);
  });

  it("finds first divergence and partial similarity", () => {
    const m = compareTexts("the cat sat", "the cat ran");
    expect(firstDivergence("the cat sat", "the cat ran")).toBe(8);
    expect(m.firstDivergenceChar).toBe(8);
    expect(m.editSimilarity).toBeGreaterThan(0.6);
    expect(m.editSimilarity).toBeLessThan(1);
    expect(m.tokenJaccard).toBeCloseTo(0.5);
  });

  it("empty texts are identical, not an error", () => {
    expect(compareTexts("", "").editSimilarity).toBe(1);
  });
});

function route(experts: number[]): NormalizedRoute {
  return {
    seq: 1,
    k: experts.length,
    picks: experts.map((expert, i) => ({
      layerRow: 0,
      layer: 0,
      expert,
      sharePermille: 1000,
      missed: false,
      ...(i > 0 ? {} : {}),
    })),
  };
}

describe("routing analysis", () => {
  it("identical routing overlaps fully", () => {
    const r = [route([1, 2, 3])];
    expect(routingOverlap(r, r).meanLayerJaccard).toBe(1);
  });

  it("disjoint routing overlaps at zero", () => {
    expect(routingOverlap([route([1, 2])], [route([9, 10])]).meanLayerJaccard).toBe(0);
  });

  it("missing observations yield unknown entropy, not zero", () => {
    const e = observedRoutingEntropy([]);
    expect(e.bits).toBeNull();
    expect(e.note).toContain("not zero");
  });
});
