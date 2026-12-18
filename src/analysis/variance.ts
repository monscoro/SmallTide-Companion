/**
 * Output-variance metrics (Startup §15.1). Cheap, interpretable, and honest
 * about missing data: metrics are only computed over text that was actually
 * observed. No semantic-embedding claims are made here.
 */

export interface TextComparison {
  lengthA: number;
  lengthB: number;
  /** 1 = identical, 0 = nothing in common (Levenshtein-based, char level). */
  editSimilarity: number | null;
  /** Jaccard over word-token sets. */
  tokenJaccard: number | null;
  /** Dice coefficient over word bigrams. */
  bigramOverlap: number | null;
  /** Index of the first differing character, or -1 when one is a prefix of the other / identical. */
  firstDivergenceChar: number;
  prefixCharsShared: number;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  // Bound the DP: beyond this size edit distance stops being a cheap metric.
  if (m * n > 4_000_000) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
}

function dice(setA: Set<string>, setB: Set<string>): number | null {
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return (2 * inter) / (setA.size + setB.size);
}

export function firstDivergence(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : limit;
}

export function compareTexts(a: string, b: string): TextComparison {
  const div = firstDivergence(a, b);
  const maxLen = Math.max(a.length, b.length);
  const editSimilarity =
    maxLen === 0 ? 1 : 1 - levenshtein(a, b) / maxLen;
  const tokA = new Set(tokens(a));
  const tokB = new Set(tokens(b));
  let tokenJaccard: number | null = null;
  if (tokA.size + tokB.size > 0) {
    let inter = 0;
    for (const t of tokA) if (tokB.has(t)) inter++;
    tokenJaccard = inter / (tokA.size + tokB.size - inter);
  }
  const bigrams = (arr: string[]) => {
    const s = new Set<string>();
    for (let i = 0; i + 1 < arr.length; i++) s.add(`${arr[i]} ${arr[i + 1]}`);
    return s;
  };
  const toksA = tokens(a);
  const toksB = tokens(b);
  return {
    lengthA: a.length,
    lengthB: b.length,
    editSimilarity,
    tokenJaccard,
    bigramOverlap:
      toksA.length < 2 || toksB.length < 2 ? null : dice(bigrams(toksA), bigrams(toksB)),
    firstDivergenceChar: div,
    prefixCharsShared: div === -1 ? Math.min(a.length, b.length) : div,
  };
}

export interface TimingStats {
  count: number;
  minMs: number | null;
  maxMs: number | null;
  meanMs: number | null;
}

export function timingStats(durationsMs: number[]): TimingStats {
  if (durationsMs.length === 0) {
    return { count: 0, minMs: null, maxMs: null, meanMs: null };
  }
  const sorted = [...durationsMs].sort((x, y) => x - y);
  return {
    count: sorted.length,
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    meanMs: sorted.reduce((a, b) => a + b, 0) / sorted.length,
  };
}
