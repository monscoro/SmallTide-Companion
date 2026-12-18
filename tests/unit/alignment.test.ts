import { describe, expect, it } from "vitest";
import {
  alignRouteToOutput,
  segmentsForOutput,
} from "../../src/analysis/timeline.js";

const segs = [
  { kind: "reasoning", text: "r".repeat(100) },
  { kind: "content", text: "c".repeat(300) },
];

describe("alignRouteToOutput (relative-progress approximation)", () => {
  it("maps start / middle / end to the right segments", () => {
    const start = alignRouteToOutput(0, 5, segs)!;
    expect(start).toMatchObject({ fraction: 0, globalChar: 0, segmentIndex: 0, kind: "reasoning", charInSegment: 0 });
    const mid = alignRouteToOutput(2, 5, segs)!;
    expect(mid).toMatchObject({ fraction: 0.5, globalChar: 200, segmentIndex: 1, kind: "content", charInSegment: 100 });
    const end = alignRouteToOutput(4, 5, segs)!;
    expect(end).toMatchObject({ fraction: 1, globalChar: 400, segmentIndex: 1, charInSegment: 300 });
  });

  it("uncertainty is roughly one route-step of output characters", () => {
    const a = alignRouteToOutput(2, 5, segs)!;
    expect(a.uncertaintyChars).toBe(100); // 400 chars / (5-1) steps
    expect(a.totalChars).toBe(400);
  });

  it("returns null without output text or routes (never a fake position)", () => {
    expect(alignRouteToOutput(0, 5, [])).toBeNull();
    expect(alignRouteToOutput(0, 0, segs)).toBeNull();
    expect(alignRouteToOutput(0, 5, [{ kind: "content", text: "" }])).toBeNull();
  });

  it("clamps out-of-range indexes", () => {
    expect(alignRouteToOutput(999, 5, segs)?.globalChar).toBe(400);
    expect(alignRouteToOutput(-2, 5, segs)?.globalChar).toBe(0);
  });
});

describe("segmentsForOutput", () => {
  it("uses recorded emission order when present", () => {
    const recorded = [
      { kind: "content", text: "a" },
      { kind: "reasoning", text: "b" },
      { kind: "content", text: "c" },
    ];
    const out = segmentsForOutput({ content: "ac", reasoning: "b", segments: recorded });
    expect(out.assumedOrder).toBe(false);
    expect(out.segments).toEqual(recorded);
  });

  it("falls back to assumed reasoning-before-content for older runs, flagged", () => {
    const out = segmentsForOutput({ content: "answer", reasoning: "thinking" });
    expect(out.assumedOrder).toBe(true);
    expect(out.segments.map((s) => s.kind)).toEqual(["reasoning", "content"]);
  });

  it("empty output stays empty", () => {
    expect(segmentsForOutput({ content: "", reasoning: "" }).segments).toEqual([]);
  });
});
