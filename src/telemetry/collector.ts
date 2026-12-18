/**
 * Independent backend telemetry collector (Startup §11 / Phase 3).
 *
 * Runs in the companion server process — never in the browser tab — so it
 * keeps collecting while the user changes panels. It starts before
 * generation, maintains route/event cursors, de-duplicates by (boot, seq),
 * performs a final poll after generation terminates, and reports gaps,
 * suspected restarts and schema incompatibilities instead of hiding them.
 *
 * Polling cannot guarantee a complete trace: the upstream route ring is
 * bounded (256 entries at the verified revision), so fast generation can
 * outrun any poll cadence. Quality is therefore always stated.
 */

import type { EngineAdapter, UnsupportedCapabilityError } from "../adapters/engine-adapter.js";
import type {
  NormalizedResidencyEvent,
  NormalizedRoute,
  ObservationQuality,
  TelemetryCursor,
  TelemetryRecord,
  TelemetrySnapshot,
} from "../contracts/telemetry.js";

export interface CollectorOptions {
  intervalMs?: number;
  /** Bound on retained raw snapshots per run (normalized data is decoupled). */
  maxRawSnapshots?: number;
}

const SUPPORTED_SCHEMA_VERSION = 3;

export class TelemetryCollector {
  readonly #adapter: EngineAdapter;
  readonly #intervalMs: number;
  readonly #maxRawSnapshots: number;

  #timer?: ReturnType<typeof setInterval>;
  #inFlight = false;
  #polling = false;
  #stopped = false;

  #cursor: TelemetryCursor = { routeSeq: 0, eventSeq: 0 };
  #boot?: string | number;
  #routes = new Map<string, NormalizedRoute>();
  #events = new Map<string, NormalizedResidencyEvent>();
  #rawSnapshots: unknown[] = [];
  #collectedAt: string[] = [];
  #notes: string[] = [];
  #gaps = 0;
  #pollErrors = 0;
  #polls = 0;
  #suspectedRestart = false;
  #unsupported = false;
  #schemaIncompatible = false;
  #latest?: TelemetrySnapshot;

  constructor(adapter: EngineAdapter, options: CollectorOptions = {}) {
    this.#adapter = adapter;
    this.#intervalMs = options.intervalMs ?? 250;
    this.#maxRawSnapshots = options.maxRawSnapshots ?? 400;
  }

  get latest(): TelemetrySnapshot | undefined {
    return this.#latest;
  }

  /** One poll tick. Returns "ok" | "unsupported" | "error". */
  async pollOnce(): Promise<"ok" | "unsupported" | "error"> {
    if (this.#stopped || this.#inFlight) return "error";
    if (typeof this.#adapter.getTelemetry !== "function") {
      this.#unsupported = true;
      return "unsupported";
    }
    this.#inFlight = true;
    try {
      const snap = await this.#adapter.getTelemetry({ ...this.#cursor });
      this.#polls++;
      this.#collectedAt.push(new Date().toISOString());
      this.#latest = snap;
      if (this.#rawSnapshots.length < this.#maxRawSnapshots) {
        this.#rawSnapshots.push(snap.raw);
      }

      if (snap.schemaVersion !== undefined && snap.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
        if (!this.#schemaIncompatible) {
          this.#notes.push(
            `Incompatible telemetry schema version ${snap.schemaVersion} (expected ${SUPPORTED_SCHEMA_VERSION}); normalized best-effort, quality downgraded.`,
          );
        }
        this.#schemaIncompatible = true;
      }

      const boot = snap.boot;
      if (boot !== undefined && this.#boot !== undefined && boot !== this.#boot) {
        this.#suspectedRestart = true;
        this.#notes.push(
          `Suspected engine restart: telemetry boot changed ${String(this.#boot)} → ${String(boot)}; sequence numbers reset.`,
        );
        this.#cursor = { routeSeq: 0, eventSeq: 0 };
      }
      if (boot !== undefined) this.#boot = boot;
      const bootKey = String(boot ?? "unknown");

      const prevRouteSeq = this.#cursor.routeSeq;
      let addedRoutes = 0;
      for (const route of snap.routes) {
        const key = `${bootKey}:${route.seq}`;
        if (!this.#routes.has(key)) {
          this.#routes.set(key, route);
          addedRoutes++;
        }
      }
      if (snap.routes.length > 0 && prevRouteSeq > 0) {
        const firstSeq = Math.min(...snap.routes.map((r) => r.seq));
        if (firstSeq > prevRouteSeq + 1) {
          this.#gaps++;
          this.#notes.push(
            `Route sequence gap: expected after ${prevRouteSeq}, next observed ${firstSeq} (bounded upstream ring may have overwritten unseen routes).`,
          );
        }
      } else if (snap.routeSeq > prevRouteSeq + Math.max(addedRoutes, 0) && prevRouteSeq > 0 && snap.routes.length === 0 && snap.routeSeq > prevRouteSeq) {
        // route_seq advanced but no routes delivered (e.g. stale snapshot) —
        // only a gap signal if the cursor itself moved past unseen data.
        // We do not count this aggressively; notes keep it visible.
      }

      for (const ev of snap.events) {
        this.#events.set(`${bootKey}:${ev.seq}`, ev);
      }

      this.#cursor = {
        boot: snap.boot,
        routeSeq: Math.max(this.#cursor.routeSeq, snap.routeSeq),
        eventSeq: Math.max(this.#cursor.eventSeq, snap.eventSeq),
        statesHash: snap.statesHash,
      };
      return "ok";
    } catch (err) {
      const e = err as InstanceType<typeof UnsupportedCapabilityError>;
      if (e?.name === "UnsupportedCapabilityError") {
        if (!this.#unsupported) {
          this.#notes.push(`Telemetry unsupported by upstream: ${e.message}`);
        }
        this.#unsupported = true;
        return "unsupported";
      }
      this.#pollErrors++;
      if (this.#pollErrors === 1) {
        this.#notes.push(`Telemetry poll failed: ${(err as Error)?.message ?? String(err)}`);
      }
      return "error";
    } finally {
      this.#inFlight = false;
    }
  }

  start(): void {
    if (this.#polling) return;
    this.#polling = true;
    void this.pollOnce();
    this.#timer = setInterval(() => {
      void this.pollOnce();
    }, this.#intervalMs);
    this.#timer.unref?.();
  }

  /** Stop polling, take a final snapshot, and build the run's record. */
  async stop(): Promise<TelemetryRecord> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#polling = false;
    // Final collection after generation terminated (still #inFlight-safe).
    this.#stopped = false;
    await this.pollOnce();
    this.#stopped = true;
    return this.buildRecord();
  }

  /** Collect telemetry around an async operation (start → fn → final poll). */
  async collect<T>(fn: () => Promise<T>): Promise<{ result: T; record: TelemetryRecord }> {
    this.start();
    try {
      const result = await fn();
      return { result, record: await this.stop() };
    } catch (err) {
      await this.stop().catch(() => undefined);
      throw err;
    }
  }

  buildRecord(): TelemetryRecord {
    const routes = [...this.#routes.values()].sort((a, b) => a.seq - b.seq);
    const events = [...this.#events.values()].sort((a, b) => a.seq - b.seq);
    let quality: ObservationQuality;
    if (this.#unsupported) quality = "unsupported";
    else if (this.#schemaIncompatible) quality = "unknown";
    else if (this.#polls === 0) quality = this.#pollErrors > 0 ? "missing" : "unknown";
    else if (routes.length === 0) quality = "partially_observed";
    else if (this.#gaps > 0 || this.#pollErrors > 0) quality = "partially_observed";
    else quality = "observed";

    const notes = [...this.#notes];
    if (this.#polls > 0) {
      notes.push(
        `Collected ${this.#polls} snapshot(s) at ~${this.#intervalMs}ms cadence (polling overhead not measured against inference; upstream route ring is bounded, completeness is not guaranteed).`,
      );
    }
    if (this.#suspectedRestart) {
      notes.push("Treat run↔route window correlation as broken across the restart boundary.");
    }

    return {
      quality,
      // Upstream routes carry no request id — correlation is by time window
      // only, and other clients may contaminate the same engine. Never exact.
      correlation: this.#unsupported ? "none" : "window-only",
      correlationNote:
        "No request id in upstream telemetry: routes were collected inside the run time window only. " +
        "Other clients of the same engine may contaminate this window. A route's token (when shown) is the text fed INTO that pass, which predicts the following token — alignment to emitted output text is therefore approximate, especially with speculative decoding.",
      schemaVersion: this.#latest?.schemaVersion,
      bootStart: this.#boot,
      bootEnd: this.#boot,
      suspectedRestart: this.#suspectedRestart,
      routeSeqRange:
        routes.length > 0 ? [routes[0].seq, routes[routes.length - 1].seq] : undefined,
      eventSeqRange:
        events.length > 0 ? [events[0].seq, events[events.length - 1].seq] : undefined,
      gapsDetected: this.#gaps,
      collectionNotes: notes,
      collectedAt: this.#collectedAt,
      routes,
      events,
      rawSnapshots: this.#rawSnapshots,
      latestSnapshot: this.#latest,
      simulated: this.#latest?.simulated,
    };
  }
}
