import { describe, expect, it } from "vitest";
import { buildSweepValues, MAX_SWEEP_VALUES } from "../../src/experiments/sweep.js";

describe("buildSweepValues", () => {
  it("temperature range with step: 0.0 → 1.2 by 0.3", () => {
    const r = buildSweepValues({ min: 0, max: 1.2, step: 0.3 });
    expect(r.ok && r.values).toEqual([0, 0.3, 0.6, 0.9, 1.2]);
  });

  it("avoids float dust (0.30000000000000004)", () => {
    const r = buildSweepValues({ min: 0.1, max: 0.5, step: 0.1 });
    expect(r.ok && r.values).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
  });

  it("integer mode dedupes rounded values (top_k style)", () => {
    const r = buildSweepValues({ min: 1, max: 5, step: 0.4, integer: true });
    expect(r.ok && r.values).toEqual([1, 2, 3, 4, 5]);
  });

  it("single-value range when min == max", () => {
    const r = buildSweepValues({ min: 0.6, max: 0.6, step: 0.1 });
    expect(r.ok && r.values).toEqual([0.6]);
  });

  it("rejects step <= 0, max < min, NaN, and oversized ranges with reasons", () => {
    expect(buildSweepValues({ min: 0, max: 1, step: 0 }).ok).toBe(false);
    expect(buildSweepValues({ min: 2, max: 1, step: 0.5 }).ok).toBe(false);
    expect(buildSweepValues({ min: NaN, max: 1, step: 0.5 }).ok).toBe(false);
    const big = buildSweepValues({ min: 0, max: 100, step: 1 });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.error).toContain(String(MAX_SWEEP_VALUES));
  });
});
