import { describe, expect, it } from "vitest";
import type { EngineAdapter } from "../../src/adapters/engine-adapter.js";
import type { TelemetrySnapshot } from "../../src/contracts/telemetry.js";
import { TelemetryCollector } from "../../src/telemetry/collector.js";

function snap(partial: Partial<TelemetrySnapshot>): TelemetrySnapshot {
  return {
    schemaVersion: 3,
    boot: 1,
    layers: [0],
    routes: [],
    routeSeq: 0,
    events: [],
    eventSeq: 0,
    raw: { partial },
    ...partial,
  };
}

function route(seq: number) {
  return {
    seq,
    k: 1,
    picks: [{ layerRow: 0, layer: 0, expert: seq, sharePermille: 1000, missed: false }],
  };
}

/** Stub adapter whose getTelemetry replays a scripted sequence of snapshots. */
function scriptedAdapter(sequence: TelemetrySnapshot[]): EngineAdapter {
  let call = 0;
  return {
    async getIdentity() {
      return { kind: "smalltide", profile: "unknown" } as never;
    },
    async getCapabilities() {
      return { profile: "unknown", capabilities: {}, defaults: {} } as never;
    },
    async listModels() {
      return [];
    },
    async *generate() {
      yield { type: "done" as const, finishReason: "stop" };
    },
    async getTelemetry() {
      const item = sequence[Math.min(call, sequence.length - 1)];
      call++;
      return item;
    },
  };
}

describe("TelemetryCollector", () => {
  it("deduplicates routes and reports gaps honestly", async () => {
    const adapter = scriptedAdapter([
      snap({ routes: [route(1), route(2)], routeSeq: 2 }),
      // same routes again (no cursor movement in stub) → dedupe, no double count
      snap({ routes: [route(1), route(2)], routeSeq: 2 }),
      // jump 2 → 5: gap (upstream ring may have overwritten 3,4)
      snap({ routes: [route(5)], routeSeq: 5 }),
    ]);
    const collector = new TelemetryCollector(adapter, { intervalMs: 5 });
    await collector.pollOnce();
    await collector.pollOnce();
    await collector.pollOnce();
    const record = collector.buildRecord();
    expect(record.routes.map((r) => r.seq)).toEqual([1, 2, 5]);
    expect(record.gapsDetected).toBe(1);
    expect(record.quality).toBe("partially_observed");
    expect(record.correlation).toBe("window-only");
    expect(record.collectionNotes.join(" ")).toContain("gap");
  });

  it("detects suspected restarts via boot change", async () => {
    const adapter = scriptedAdapter([
      snap({ boot: 1, routes: [route(1)], routeSeq: 1 }),
      snap({ boot: 2, routes: [route(1)], routeSeq: 1 }),
    ]);
    const collector = new TelemetryCollector(adapter, { intervalMs: 5 });
    await collector.pollOnce();
    await collector.pollOnce();
    const record = collector.buildRecord();
    expect(record.suspectedRestart).toBe(true);
    // Same seq under a different boot is a different observation (kept apart).
    expect(record.routes).toHaveLength(2);
  });

  it("marks unsupported telemetry instead of inventing zeroes", async () => {
    const { UnsupportedCapabilityError } = await import(
      "../../src/adapters/engine-adapter.js"
    );
    const adapter = scriptedAdapter([]);
    adapter.getTelemetry = async () => {
      throw new UnsupportedCapabilityError("expertMap.json");
    };
    const collector = new TelemetryCollector(adapter, { intervalMs: 5 });
    expect(await collector.pollOnce()).toBe("unsupported");
    const record = collector.buildRecord();
    expect(record.quality).toBe("unsupported");
    expect(record.correlation).toBe("none");
    expect(record.routes).toEqual([]);
  });
});
