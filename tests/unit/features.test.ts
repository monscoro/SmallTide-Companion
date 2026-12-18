import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  extractRoutingFeatures,
  routingSimilarity,
  routingVector,
} from "../../src/analysis/features.js";
import { MockEngineAdapter } from "../../src/adapters/mock-adapter.js";
import type { NormalizedRoute } from "../../src/contracts/telemetry.js";

/** layers[l] = picks of layer l as [expert, sharePermille, missed?]. */
function route(seq: number, layers: Array<Array<[number, number, boolean?]>>): NormalizedRoute {
  return {
    seq,
    k: 2,
    picks: layers.flatMap((picks, layerRow) =>
      picks.map(([expert, sharePermille, missed]) => ({
        layerRow,
        layer: layerRow,
        expert,
        sharePermille,
        missed: missed ?? false,
      })),
    ),
  };
}

const R0 = route(1, [
  [[0, 600], [1, 400]],
  [[2, 500], [3, 500]],
]);
const R1 = route(2, [
  [[0, 700], [2, 300]],
  [[3, 1000, true]],
]);
const GRID = { layerRows: 2, expertsPerLayer: 4 };

interface LiveFixture {
  _source: Record<string, unknown>;
  a: { routes: Array<{ seq: number; pos?: number; k?: number; picks: number[][] }> };
  b: { routes: Array<{ seq: number; pos?: number; k?: number; picks: number[][] }> };
}
const live = JSON.parse(
  readFileSync(new URL("../fixtures/live-qwen4-routes.json", import.meta.url), "utf-8"),
) as LiveFixture;
const expand = (r: LiveFixture["a"]["routes"][number]): NormalizedRoute => ({
  seq: r.seq,
  pos: r.pos,
  k: r.k,
  picks: r.picks.map(([layerRow, expert, sharePermille]) => ({
    layerRow,
    expert,
    sharePermille,
    missed: false,
  })),
});
const liveA = (): NormalizedRoute[] => live.a.routes.map(expand);
const liveB = (): NormalizedRoute[] => live.b.routes.map(expand);

describe("extractRoutingFeatures — exact hand-built case", () => {
  const f = extractRoutingFeatures({
    routes: [R0, R1],
    expertsPerLayer: 4,
    quality: "observed",
    gapsDetected: 0,
  });

  it("computes mean routing mass per (layer, expert) per pass", () => {
    const share = (layerRow: number, expert: number) =>
      f.cells.find((c) => c.layerRow === layerRow && c.expert === expert)?.share;
    expect(share(0, 0)).toBeCloseTo(0.65, 10); // (600 + 700)‰ / 2 passes
    expect(share(0, 1)).toBeCloseTo(0.2, 10);
    expect(share(0, 2)).toBeCloseTo(0.15, 10);
    expect(share(1, 2)).toBeCloseTo(0.25, 10);
    expect(share(1, 3)).toBeCloseTo(0.75, 10);
    // Every layer's observed shares sum to 1 (upstream normalises top-k to 1000‰).
    for (const layer of f.perLayer) expect(layer.shareTotal).toBeCloseTo(1, 10);
  });

  it("reports diversity: coverage, entropy, distinct cells", () => {
    expect(f.layerRows).toBe(2);
    expect(f.distinctCells).toBe(5); // layer 0: {0,1,2}, layer 1: {2,3} — counted per layer
    expect(f.gridCoverage).toBeCloseTo(0.625, 10); // 5 of 2×4 cells
    expect(f.perLayer[0].distinctExperts).toBe(3);
    expect(f.perLayer[0].coverage).toBeCloseTo(0.75, 10);
    expect(f.perLayer[1].coverage).toBeCloseTo(0.5, 10);
    // H([0.65, 0.2, 0.15]) = 1.2789 bits, H([0.25, 0.75]) = 0.8113 bits.
    expect(f.perLayer[0].entropyBits).toBeCloseTo(1.2789, 3);
    expect(f.perLayer[1].entropyBits).toBeCloseTo(0.8113, 3);
    expect(f.meanLayerEntropyBits).toBeCloseTo(1.0451, 3);
  });

  it("counts missed picks without hiding them", () => {
    expect(f.totalPicks).toBe(7); // 4 picks in R0 + 3 in R1
    expect(f.missedPicks).toBe(1);
    expect(f.missedPickFraction).toBeCloseTo(1 / 7, 10);
    expect(f.cells.find((c) => c.layerRow === 1 && c.expert === 3)?.missed).toBe(1);
    expect(f.perLayer[1].missedPicks).toBe(1);
  });

  it("extracts within-layer co-occurrence with Jaccard", () => {
    expect(f.coOccurrence).toHaveLength(3);
    // (0,1) in layer 0: together once, A picked twice, B once → 1/(2+1−1).
    expect(f.coOccurrence[0]).toEqual({
      layerRow: 0,
      expertA: 0,
      expertB: 1,
      together: 1,
      pickedA: 2,
      pickedB: 1,
      jaccard: 0.5,
    });
    const layer1 = f.coOccurrence.find((p) => p.layerRow === 1);
    // 2 and 3 once together; 3 is picked in both passes → 1/(1+2−1).
    expect(layer1).toMatchObject({ expertA: 2, expertB: 3, together: 1, pickedA: 1, pickedB: 2, jaccard: 0.5 });
  });

  it("is invariant to the order of routes", () => {
    const shuffled = extractRoutingFeatures({
      routes: [R1, R0],
      expertsPerLayer: 4,
      quality: "observed",
      gapsDetected: 0,
    });
    expect(shuffled.cells).toEqual(f.cells);
    expect(shuffled.coOccurrence).toEqual(f.coOccurrence);
    expect(shuffled.perLayer).toEqual(f.perLayer);
  });
});

describe("extractRoutingFeatures — honesty rules", () => {
  it("returns unknown (null), never zero, when nothing was recorded", () => {
    const f = extractRoutingFeatures({ routes: [], expertsPerLayer: 256 });
    expect(f.empty).toBe(true);
    expect(f.routeCount).toBe(0);
    expect(f.meanLayerEntropyBits).toBeNull();
    expect(f.gridCoverage).toBeNull();
    expect(f.missedPickFraction).toBeNull();
    expect(f.cells).toEqual([]);
    expect(f.observedEntropy.bits).toBeNull();
    expect(f.notes.join(" ")).toContain("unknown, not zero");
  });

  it("states window completeness and never implies completeness when unknown", () => {
    const complete = extractRoutingFeatures({ routes: [R0], quality: "observed", gapsDetected: 0 });
    const partial = extractRoutingFeatures({
      routes: [R0],
      quality: "partially_observed",
      gapsDetected: 2,
    });
    const unstated = extractRoutingFeatures({ routes: [R0] });
    expect(complete.windowComplete).toBe(true);
    expect(complete.notes.join(" ")).not.toContain("incomplete");
    expect(partial.windowComplete).toBe(false);
    expect(partial.notes.join(" ")).toContain("gaps detected: 2");
    expect(unstated.windowComplete).toBeNull();
    expect(unstated.notes.join(" ")).toContain("not supplied");
  });

  it("leaves coverage null when the grid was not reported", () => {
    const f = extractRoutingFeatures({ routes: [R0] });
    expect(f.expertsPerLayer).toBeNull();
    expect(f.gridCoverage).toBeNull();
    expect(f.perLayer[0].coverage).toBeNull();
  });
});

describe("routingVector", () => {
  const f = extractRoutingFeatures({ routes: [R0, R1], expertsPerLayer: 4 });

  it("lays shares out row-major over the common grid", () => {
    const v = routingVector(f, GRID);
    expect(v).toHaveLength(8);
    expect([...v].map((x) => Math.round(x * 1000))).toEqual([650, 200, 150, 0, 0, 0, 250, 750]);
  });

  it("refuses a grid that would silently drop observed cells", () => {
    expect(() => routingVector(f, { layerRows: 2, expertsPerLayer: 2 })).toThrow(RangeError);
    expect(() => routingVector(f, { layerRows: 1, expertsPerLayer: 4 })).toThrow(RangeError);
    expect(() => routingVector(f, { layerRows: 0, expertsPerLayer: 4 })).toThrow();
  });
});

describe("routingSimilarity", () => {
  const f = extractRoutingFeatures({ routes: [R0, R1], expertsPerLayer: 4 });

  it("is 1 / 0 against itself", () => {
    const s = routingSimilarity(f, f);
    expect(s.cosine).toBeCloseTo(1, 12);
    expect(s.meanLayerTotalVariation).toBeCloseTo(0, 12);
    expect(s.meanLayerJaccard).toBeCloseTo(1, 12);
    expect(s.overallJaccard).toBeCloseTo(1, 12);
  });

  it("is 0 / 1 for fully disjoint observed patterns", () => {
    const g = extractRoutingFeatures({ routes: [route(9, [[[3, 1000]]])] });
    const s = routingSimilarity(f, g);
    expect(s.cosine).toBeCloseTo(0, 12);
    // layer 0: disjoint shares → 1; layer 1: only f has shares → ½; mean = 0.75.
    expect(s.meanLayerTotalVariation).toBeCloseTo(0.75, 12);
    expect(s.overallJaccard).toBe(0);
    expect(s.layersCompared).toBe(1); // layer 1 has no experts in g
  });

  it("returns nulls when a run has no recorded routing", () => {
    const s = routingSimilarity(f, extractRoutingFeatures({ routes: [] }));
    expect(s.cosine).toBeNull();
    expect(s.meanLayerTotalVariation).toBeNull();
    expect(s.note).toContain("no recorded routing observations");
  });

  it("cosine is dominated by heavily shared cells; distance and Jaccard are not", () => {
    // One near-always-routed expert in every pass, plus a varying small rest —
    // the shape seen in the live Qwen4 recordings.
    const shared = route(1, [[[0, 900], [1, 100]]]);
    const other = route(2, [[[0, 900], [2, 100]]]);
    const f1 = extractRoutingFeatures({ routes: [shared] });
    const f2 = extractRoutingFeatures({ routes: [other] });
    const s = routingSimilarity(f1, f2);
    expect(s.cosine).toBeGreaterThan(0.98); // looks "almost identical" …
    expect(s.meanLayerTotalVariation).toBeCloseTo(0.1, 10); // … while 10% of the mass differs …
    expect(s.meanLayerJaccard).toBeCloseTo(1 / 3, 12); // … and two of three experts differ.
  });

  it("refuses indices that would collide in the integer key space", () => {
    expect(() =>
      extractRoutingFeatures({
        routes: [{ seq: 1, picks: [{ layerRow: 70_000, expert: 1, sharePermille: 1, missed: false }] }],
      }),
    ).toThrow(RangeError);
  });
});

describe("live fixture — recorded Qwen4 routes (40×256, k=8)", () => {
  // Reference values computed independently (plain Python) from the same routes.
  it("matches the independent reference for window A", () => {
    const f = extractRoutingFeatures({
      routes: liveA(),
      expertsPerLayer: 256,
      quality: "observed",
      gapsDetected: 0,
    });
    expect(f.routeCount).toBe(8);
    expect(f.totalPicks).toBe(2560); // 8 passes × 40 layers × 8 picks
    expect(f.layerRows).toBe(40);
    expect(f.distinctCells).toBe(1042);
    expect(f.windowComplete).toBe(true);
    expect(f.cells.find((c) => c.layerRow === 35 && c.expert === 247)?.share).toBeCloseTo(0.351, 9);
    expect(f.coOccurrence[0]).toMatchObject({
      layerRow: 3,
      expertA: 15,
      expertB: 244,
      together: 8,
      pickedA: 8,
      pickedB: 8,
      jaccard: 1,
    });
  });

  it("keeps real-data invariants: normalised layers, bounded entropy and coverage", () => {
    for (const routes of [liveA(), liveB()]) {
      const f = extractRoutingFeatures({ routes, expertsPerLayer: 256 });
      expect(f.perLayer).toHaveLength(40);
      for (const layer of f.perLayer) {
        expect(layer.routes).toBe(8);
        expect(layer.picks).toBe(64);
        expect(layer.shareTotal).toBeGreaterThan(0.99);
        expect(layer.shareTotal).toBeLessThan(1.01);
        expect(layer.distinctExperts).toBeGreaterThan(8);
        expect(layer.distinctExperts).toBeLessThanOrEqual(256);
        // Observed 3.02–4.90 bits in the reference windows; ceiling is log2(256).
        expect(layer.entropyBits).toBeGreaterThan(3);
        expect(layer.entropyBits).toBeLessThan(5);
      }
      expect(f.meanLayerEntropyBits).toBeGreaterThan(3);
      expect(f.meanLayerEntropyBits).toBeLessThan(5);
      expect(f.missedPicks).toBe(0);
    }
  });

  it("matches the independent reference for the cross-window similarity", () => {
    const s = routingSimilarity(
      extractRoutingFeatures({ routes: liveA(), expertsPerLayer: 256 }),
      extractRoutingFeatures({ routes: liveB(), expertsPerLayer: 256 }),
    );
    expect(s.cosine).toBeCloseTo(0.729519, 5);
    expect(s.meanLayerTotalVariation).toBeCloseTo(0.509591, 5);
    expect(s.layersCompared).toBe(40);
    expect(s.cosine).toBeGreaterThan(0);
    expect(s.cosine).toBeLessThan(1);
  });

  it("builds the dense 10 240-cell vector with unit shares per layer", () => {
    const f = extractRoutingFeatures({ routes: liveA(), expertsPerLayer: 256 });
    const v = routingVector(f, { layerRows: 40, expertsPerLayer: 256 });
    expect(v).toHaveLength(10_240);
    expect([...v].filter((x) => x !== 0)).toHaveLength(1042);
    for (let layer = 0; layer < 40; layer++) {
      let sum = 0;
      for (let e = 0; e < 256; e++) sum += v[layer * 256 + e];
      expect(sum).toBeGreaterThan(0.99);
      expect(sum).toBeLessThan(1.01);
    }
    expect(() => routingVector(f, { layerRows: 39, expertsPerLayer: 256 })).toThrow(RangeError);
  });
});

describe("mock fixture — simulated engine routes (64 experts, unnormalised shares)", () => {
  it("handles the simulated engine's shape without NaN or fake normalisation", async () => {
    // A fresh mock has no routes: generation advances its synthetic route ring.
    const mock = new MockEngineAdapter();
    for await (const _event of mock.generate({ messages: [{ role: "user", content: "mock" }], settings: {} })) {
      void _event;
    }
    const { routes } = await mock.getTelemetry();
    expect(routes.length).toBeGreaterThan(0);

    const f = extractRoutingFeatures({ routes, expertsPerLayer: 64, quality: "observed" });
    expect(f.empty).toBe(false);
    expect(f.routeCount).toBe(routes.length);
    expect(f.totalPicks).toBe(routes.reduce((n, r) => n + r.picks.length, 0));
    expect(f.windowComplete).toBe(true); // quality supplied explicitly
    expect(f.perLayer.length).toBeGreaterThan(0);
    for (const layer of f.perLayer) {
      expect(Number.isNaN(layer.entropyBits)).toBe(false);
      expect(layer.distinctExperts).toBeLessThanOrEqual(64);
    }
    expect(Number.isNaN(f.meanLayerEntropyBits ?? 0)).toBe(false);

    // The simulator marks ~5% of its picks as missed; they are counted, not dropped.
    const missed = routes.reduce((n, r) => n + r.picks.filter((p) => p.missed).length, 0);
    expect(f.missedPicks).toBe(missed);
    expect(f.missedPickFraction).toBeCloseTo(missed / f.totalPicks, 12);

    // Simulated shares are random: they must not look like normalised top-k mass.
    expect(f.perLayer.some((l) => Math.abs(l.shareTotal - 1) >= 0.01)).toBe(true);
    expect(routingSimilarity(f, f).cosine).toBeCloseTo(1, 12);
  });
});
