/**
 * Word-level diff for side-by-side response comparison (M4 compare view).
 *
 * Tokenizes into word/whitespace runs and computes an LCS alignment.
 * Tokens only in A surface as deletions on the A side, tokens only in B as
 * insertions on the B side — purely presentational: a highlight means
 * "this word is not part of the common subsequence", NOT a semantic
 * judgment about either answer.
 *
 * Bounded: if the DP would exceed ~4M cells we return null and callers fall
 * back to plain side-by-side text with a note.
 */

export interface DiffToken {
  text: string;
  kind: "same" | "onlyA" | "onlyB";
}

export interface WordDiff {
  aTokens: DiffToken[];
  bTokens: DiffToken[];
}

const MAX_CELLS = 4_000_000;

export function tokenizeWords(text: string): string[] {
  return text.match(/\S+|\s+/g) ?? [];
}

export function diffWords(a: string, b: string): WordDiff | null {
  const aTok = tokenizeWords(a);
  const bTok = tokenizeWords(b);
  if ((aTok.length + 1) * (bTok.length + 1) > MAX_CELLS) return null;

  const n = aTok.length;
  const m = bTok.length;
  // LCS DP table (backtrack needs the full table; sizes are bounded above).
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = aTok[i] === bTok[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const aOut: DiffToken[] = [];
  const bOut: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aTok[i] === bTok[j]) {
      aOut.push({ text: aTok[i], kind: "same" });
      bOut.push({ text: bTok[j], kind: "same" });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      aOut.push({ text: aTok[i], kind: "onlyA" });
      i++;
    } else {
      bOut.push({ text: bTok[j], kind: "onlyB" });
      j++;
    }
  }
  while (i < n) aOut.push({ text: aTok[i++], kind: "onlyA" });
  while (j < m) bOut.push({ text: bTok[j++], kind: "onlyB" });
  return { aTokens: aOut, bTokens: bOut };
}
