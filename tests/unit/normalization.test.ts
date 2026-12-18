import { describe, expect, it } from "vitest";
import {
  buildExpertMapQuery,
  decodeCompactPicks,
  normalizeExpertMap,
} from "../../src/telemetry/normalization.js";

const baseSnapshot = {
  version: 3,
  boot: 12345,
  model: "qwen4-35b-a3b",
  engine: "qwen4",
  sampled_at: 1760000000,
  busy: true,
  stale: false,
  layers: [10, 12],
  experts_per_layer: 4,
  physical_layers: 2,
  total_experts: 8,
  state_names: ["not_loaded", "resident", "hot", "loading"],
  counts: { not_loaded: 4, resident: 3, hot: 1, loading: 0 },
  states: ["0110", "1000"],
  states_hash: "abc",
  has_demand: false,
  demand: null,
  events: [[1, 12, 0, 3, 1, 450, -1, -1]],
  event_seq: 1,
  event_kinds: ["", "hot read"],
  route_seq: 7,
  tokens_shown: false,
};

describe("normalizeExpertMap (full routes)", () => {
  it("expands flat picks into layer rows and preserves raw", () => {
    const raw = {
      ...baseSnapshot,
      routes: [
        // k=2, 2 layers → picks flattened [row0pick0, row0pick1, row1pick0, row1pick1]
        { seq: 7, age_ms: 3, lane: 0, pos: 41, token: " the", k: 2, experts: [1, 2, 0, 3], share: [600, 400, 700, 300], missed: "0001" },
      ],
    };
    const snap = normalizeExpertMap(raw);
    expect(snap.schemaVersion).toBe(3);
    expect(snap.routeSeq).toBe(7);
    expect(snap.routes).toHaveLength(1);
    expect(snap.routes[0].tokenText).toBe(" the");
    expect(snap.routes[0].tokenId).toBeNull();
    expect(snap.routes[0].picks).toEqual([
      { layerRow: 0, layer: 10, expert: 1, sharePermille: 600, missed: false },
      { layerRow: 0, layer: 10, expert: 2, sharePermille: 400, missed: false },
      { layerRow: 1, layer: 12, expert: 0, sharePermille: 700, missed: false },
      { layerRow: 1, layer: 12, expert: 3, sharePermille: 300, missed: true },
    ]);
    expect(snap.events[0]).toMatchObject({ seq: 1, layer: 10, expert: 3, kindName: "hot read" });
    expect(snap.raw).toBe(raw);
  });
});

describe("compact route decoding", () => {
  it("decodes [expert, (missed<<7)|share0_127] pairs", () => {
    // Mirrors the upstream unit-test fixture encoding.
    const bytes = [3, 64, 127, 0x80 | 127, 0, 0, 64, 0x80 | 32];
    const b64 = Buffer.from(bytes).toString("base64");
    const picks = decodeCompactPicks(b64);
    expect(picks.map((p) => p.expert)).toEqual([3, 127, 0, 64]);
    expect(picks.map((p) => p.missed)).toEqual([false, true, false, true]);
    expect(picks[0].sharePermille).toBeGreaterThan(490);
    expect(picks[0].sharePermille).toBeLessThan(515);
    expect(picks[1].sharePermille).toBe(1000);
  });

  it("normalizes a compact snapshot route", () => {
    const bytes = [1, 127, 2, 0, 3, 64, 0, 0];
    const raw = {
      ...baseSnapshot,
      routes: [{ seq: 9, age_ms: 1, lane: 0, pos: 5, token: null, k: 2, p: Buffer.from(bytes).toString("base64") }],
    };
    const snap = normalizeExpertMap(raw);
    expect(snap.routes[0].picks).toHaveLength(4);
    expect(snap.routes[0].picks[2]).toMatchObject({ layerRow: 1, layer: 12, expert: 3 });
  });
});

describe("buildExpertMapQuery", () => {
  it("passes cursors and hash upstream", () => {
    const q = buildExpertMapQuery({ routeSeq: 41, eventSeq: 7, statesHash: "0123abcd" });
    expect(q).toContain("since=41");
    expect(q).toContain("events_since=7");
    expect(q).toContain("states_hash=0123abcd");
  });
});
