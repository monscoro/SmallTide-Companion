import { describe, expect, it } from "vitest";
import { fitPca, jacobiEigenSym, projectPca } from "../../src/analysis/pca.js";

const norm = (v: Float64Array) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const dot = (a: Float64Array, b: Float64Array) => a.reduce((s, x, i) => s + x * b[i], 0);

describe("jacobiEigenSym", () => {
  it("solves a known 2×2 symmetric matrix", () => {
    const { values, vectors } = jacobiEigenSym([
      [2, 1],
      [1, 2],
    ]);
    const sorted = [...values].sort((a, b) => b - a);
    expect(sorted[0]).toBeCloseTo(3, 12);
    expect(sorted[1]).toBeCloseTo(1, 12);
    // A·v = λ·v for every eigenpair.
    const a = [
      [2, 1],
      [1, 2],
    ];
    values.forEach((lambda, k) => {
      for (let i = 0; i < 2; i++) {
        const av = a[i][0] * vectors[0][k] + a[i][1] * vectors[1][k];
        expect(av).toBeCloseTo(lambda * vectors[i][k], 12);
      }
    });
  });

  it("keeps eigenvectors orthonormal", () => {
    const { vectors } = jacobiEigenSym([
      [4, 1, 0.5],
      [1, 3, 0.2],
      [0.5, 0.2, 2],
    ]);
    for (let k = 0; k < 3; k++) {
      const col = (k: number) => Float64Array.from([vectors[0][k], vectors[1][k], vectors[2][k]]);
      expect(norm(col(k))).toBeCloseTo(1, 12);
      if (k > 0) expect(dot(col(k - 1), col(k))).toBeCloseTo(0, 12);
    }
  });

  it("rejects non-square input", () => {
    expect(() => jacobiEigenSym([[1, 2, 3]])).toThrow();
    expect(() => jacobiEigenSym([])).toThrow();
  });
});

describe("fitPca", () => {
  // Five points spread mostly along x with a small y/z wobble.
  const vectors = [
    Float64Array.from([1, 0.1, 0]),
    Float64Array.from([2, -0.1, 0.2]),
    Float64Array.from([3, 0.2, -0.1]),
    Float64Array.from([4, 0, 0.1]),
    Float64Array.from([5, -0.2, -0.2]),
  ];

  it("finds the dominant direction first and explains most variance with it", () => {
    const fit = fitPca(vectors, 3);
    expect(fit.n).toBe(5);
    expect(fit.d).toBe(3);
    expect(Math.abs(fit.axes[0][0])).toBeGreaterThan(0.99);
    // x carries 10 of 10.2 squared mass here; mixing leaves ≈ 0.985.
    expect(fit.explainedVarianceRatio[0]).toBeGreaterThan(0.95);
    // Descending, bounded, and at most n − 1 non-zero components.
    for (let i = 1; i < fit.explainedVarianceRatio.length; i++) {
      expect(fit.explainedVarianceRatio[i]).toBeLessThanOrEqual(fit.explainedVarianceRatio[i - 1]);
    }
    expect(fit.explainedVarianceRatio.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1 + 1e-12);
    expect(fit.axes.length).toBeLessThanOrEqual(4);
  });

  it("has orthonormal axes", () => {
    const fit = fitPca(vectors, 3);
    fit.axes.forEach((axis, i) => {
      expect(norm(axis)).toBeCloseTo(1, 10);
      if (i > 0) expect(dot(fit.axes[i - 1], axis)).toBeCloseTo(0, 10);
    });
  });

  it("reconstructs the data exactly when keeping every non-zero component", () => {
    // 3-dimensional data: rank ≤ min(d, n − 1) = 3.
    const fit = fitPca(vectors, 10);
    expect(fit.axes.length).toBe(3);
    vectors.forEach((v) => {
      const scores = projectPca(fit, v);
      for (let t = 0; t < v.length; t++) {
        let reconstructed = fit.mean[t];
        scores.forEach((s, k) => (reconstructed += s * fit.axes[k][t]));
        expect(reconstructed).toBeCloseTo(v[t], 9);
      }
    });
  });

  it("is deterministic and independent of input order (signs included)", () => {
    const a = fitPca(vectors, 3);
    const b = fitPca(vectors, 3);
    const reversed = fitPca([...vectors].reverse(), 3);
    a.axes.forEach((axis, k) => {
      // Repeated fits are bit-identical; a reversed summation order differs
      // only in the last ulp, so compare numerically there.
      expect([...axis]).toEqual([...b.axes[k]]);
      axis.forEach((x, t) => expect(x).toBeCloseTo(reversed.axes[k][t], 12));
    });
    a.explainedVarianceRatio.forEach((r, k) =>
      expect(r).toBeCloseTo(reversed.explainedVarianceRatio[k], 12),
    );
  });

  it("yields no axes for identical vectors instead of NaN", () => {
    const same = Float64Array.from([0.5, 0.25, 0.25]);
    const fit = fitPca([same, same, same], 2);
    expect(fit.axes).toEqual([]);
    expect(fit.explainedVarianceRatio).toEqual([]);
    expect(projectPca(fit, same)).toEqual([]);
  });

  it("returns one axis for two vectors (PC2 is not invented)", () => {
    const fit = fitPca([Float64Array.from([0, 1]), Float64Array.from([2, 3])], 3);
    expect(fit.axes).toHaveLength(1);
    expect(projectPca(fit, Float64Array.from([2, 3]))).toHaveLength(1);
  });

  it("rejects bad input", () => {
    expect(() => fitPca([], 2)).toThrow();
    expect(() => fitPca([Float64Array.from([1])], 0)).toThrow();
    expect(() => fitPca([Float64Array.from([1]), Float64Array.from([1, 2])], 1)).toThrow();
    expect(() => fitPca([Float64Array.from([])], 1)).toThrow();
  });
});

describe("projectPca", () => {
  it("maps the mean to the origin and rejects wrong dimensions", () => {
    const fit = fitPca([Float64Array.from([1, 2]), Float64Array.from([3, 4])], 1);
    expect(projectPca(fit, fit.mean)[0]).toBeCloseTo(0, 12);
    expect(() => projectPca(fit, Float64Array.from([1]))).toThrow();
  });
});
