/**
 * PCA over observed routing-share vectors (M5 slice 2, Startup §22).
 *
 * Pure and deterministic. Uses the N×N Gram matrix (runs ≪ features): its
 * eigenvectors give the projections directly, and the axes in feature space
 * are recovered as Σ qᵢ·(xᵢ − mean)/√λ. Centering matters here: the raw
 * shares are dominated by experts routed in nearly every pass (cosine stays
 * ≈ 1 across very different runs), so the projection is of deviations from
 * the mean, not of the absolute shares.
 *
 * Epistemics: the input vectors are observed top-k shares from recorded
 * windows (window-only correlation). The result is a projection of OBSERVED
 * routing patterns — NOT the model's latent space, and distances in it are
 * not semantic distances.
 */

export interface PcaFit {
  /** Number of fitted vectors. */
  n: number;
  /** Dimension of the feature space. */
  d: number;
  mean: Float64Array;
  /** Unit axes in feature space, descending variance, deterministic signs. */
  axes: Float64Array[];
  /** Eigenvalues of the centered Gram matrix (descending, ≥ 0). */
  eigenvalues: number[];
  /** eigenvalue / total variance (0 when there is no variance at all). */
  explainedVarianceRatio: number[];
}

/**
 * Cyclic Jacobi eigen-decomposition of a symmetric matrix. Deterministic;
 * returns eigenvalues and eigenvectors as columns (`vectors[i][k]` is the
 * i-th entry of the k-th eigenvector).
 */
export function jacobiEigenSym(input: number[][]): { values: number[]; vectors: number[][] } {
  const n = input.length;
  if (n === 0 || input.some((row) => row.length !== n)) {
    throw new Error("jacobiEigenSym needs a non-empty square matrix");
  }
  const a = input.map((row) => [...row]);
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  );
  let scale = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) scale = Math.max(scale, Math.abs(a[i][j]));
  const tolerance = Math.max(1e-14 * (scale || 1), Number.MIN_VALUE);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] * a[p][q];
    if (Math.sqrt(off) <= tolerance) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p][q];
        if (Math.abs(apq) <= tolerance) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]), vectors: v };
}

export function fitPca(vectors: Float64Array[], components: number): PcaFit {
  const n = vectors.length;
  if (n === 0) throw new Error("fitPca needs at least one vector");
  if (!Number.isInteger(components) || components <= 0) {
    throw new Error("components must be a positive integer");
  }
  const d = vectors[0].length;
  if (d === 0) throw new Error("vectors must not be empty");
  if (vectors.some((v) => v.length !== d)) {
    throw new Error("all vectors must have the same dimension");
  }

  const mean = new Float64Array(d);
  for (const v of vectors) for (let t = 0; t < d; t++) mean[t] += v[t] / n;

  const gram: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let s = 0;
      for (let t = 0; t < d; t++) s += (vectors[i][t] - mean[t]) * (vectors[j][t] - mean[t]);
      gram[i][j] = s;
      gram[j][i] = s;
    }
  }

  const { values, vectors: q } = jacobiEigenSym(gram);
  const order = [...values.keys()].sort((x, y) => values[y] - values[x] || x - y);
  const total = values.reduce((acc, v) => acc + Math.max(0, v), 0);

  const axes: Float64Array[] = [];
  const eigenvalues: number[] = [];
  const explainedVarianceRatio: number[] = [];
  for (const idx of order) {
    if (axes.length >= Math.min(components, n)) break;
    const lambda = values[idx];
    // Rank of centered data is ≤ n − 1; zero-variance directions carry nothing.
    if (lambda <= 1e-12 * Math.max(1, total)) break;
    const root = Math.sqrt(lambda);
    const axis = new Float64Array(d);
    for (let i = 0; i < n; i++) {
      const weight = q[i][idx] / root;
      if (weight === 0) continue;
      for (let t = 0; t < d; t++) axis[t] += weight * (vectors[i][t] - mean[t]);
    }
    // Deterministic sign: the largest-magnitude entry is positive.
    let maxAbs = -1;
    let maxIdx = 0;
    for (let t = 0; t < d; t++) {
      if (Math.abs(axis[t]) > maxAbs) {
        maxAbs = Math.abs(axis[t]);
        maxIdx = t;
      }
    }
    if (axis[maxIdx] < 0) for (let t = 0; t < d; t++) axis[t] = -axis[t];
    axes.push(axis);
    eigenvalues.push(lambda);
    explainedVarianceRatio.push(total > 0 ? lambda / total : 0);
  }
  return { n, d, mean, axes, eigenvalues, explainedVarianceRatio };
}

/** Scores of one vector on the fitted axes (the vector is centered first). */
export function projectPca(fit: PcaFit, vector: Float64Array): number[] {
  if (vector.length !== fit.d) {
    throw new Error(`vector has ${vector.length} entries, the fit expects ${fit.d}`);
  }
  return fit.axes.map((axis) => {
    let s = 0;
    for (let t = 0; t < fit.d; t++) s += (vector[t] - fit.mean[t]) * axis[t];
    return s;
  });
}
