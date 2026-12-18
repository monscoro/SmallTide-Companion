import { describe, expect, it } from "vitest";
import { diffWords, tokenizeWords } from "../../src/analysis/diff.js";

describe("diffWords", () => {
  it("identical texts are all 'same' and reconstruct exactly", () => {
    const d = diffWords("hello world", "hello world")!;
    expect(d.aTokens.every((t) => t.kind === "same")).toBe(true);
    expect(d.aTokens.map((t) => t.text).join("")).toBe("hello world");
    expect(d.bTokens.map((t) => t.text).join("")).toBe("hello world");
  });

  it("marks insertions only-in-B and deletions only-in-A", () => {
    const d = diffWords("the cat sat", "the dog sat down")!;
    const aJoined = d.aTokens.map((t) => t.text).join("");
    const bJoined = d.bTokens.map((t) => t.text).join("");
    expect(aJoined).toBe("the cat sat");
    expect(bJoined).toBe("the dog sat down");
    const words = (ts: typeof d.aTokens, kind: string) =>
      ts.filter((t) => t.kind === kind && t.text.trim() !== "").map((t) => t.text);
    expect(words(d.aTokens, "onlyA")).toEqual(["cat"]);
    expect(words(d.bTokens, "onlyB")).toEqual(["dog", "down"]);
  });

  it("tokenizes words and whitespace runs", () => {
    expect(tokenizeWords("a  b\nc")).toEqual(["a", "  ", "b", "\n", "c"]);
    expect(tokenizeWords("")).toEqual([]);
  });

  it("empty vs non-empty diffs cleanly", () => {
    const d = diffWords("", "x y")!;
    expect(d.aTokens).toEqual([]);
    expect(d.bTokens.every((t) => t.kind === "onlyB")).toBe(true);
  });

  it("returns null beyond the DP bound instead of hanging", () => {
    const huge = "word ".repeat(3000);
    expect(diffWords(huge, huge)).toBeNull();
  });
});
