/**
 * Telemetry contracts (Startup §§10–11, 15–16).
 *
 * Raw upstream payloads are always preserved verbatim alongside the
 * normalized form. A missing value is not a zero; an unknown state is not a
 * negative result. Routing observations are global engine observations —
 * upstream provides no request id, so run↔route correlation is window-based
 * and its quality is stated explicitly, never implied to be exact.
 */

export type ObservationQuality =
  | "observed"
  | "partially_observed"
  | "missing"
  | "unknown"
  | "unsupported";

export type CorrelationQuality =
  | "exact" // reserved for a future upstream request-id; never claimed today
  | "window-only" // correlated by collection time window only
  | "partial"
  | "none";

export interface NormalizedPick {
  /** Row index into the snapshot's `layers` array. */
  layerRow: number;
  /** Model layer index for that row (layers[layerRow]), if known. */
  layer?: number;
  expert: number;
  /** Routing share in thousandths (0–1000), as sent upstream. Top-k only. */
  sharePermille: number;
  /** True when the pick was not resident and not rescued (pass skipped it). */
  missed: boolean;
}

export interface NormalizedRoute {
  seq: number;
  ageMs?: number;
  lane?: number;
  /** Token position of the pass, as reported upstream. */
  pos?: number;
  /**
   * Token id is NOT exposed in the upstream JSON (only decoded text or null).
   * Kept in the contract for a future upstream token-id capability.
   */
  tokenId?: number | null;
  /** Decoded token text — only present to loopback peers upstream. */
  tokenText?: string | null;
  k?: number;
  picks: NormalizedPick[];
}

export interface NormalizedResidencyEvent {
  seq: number;
  ageMs?: number;
  layerRow: number;
  layer?: number;
  expert: number;
  kind: number;
  kindName?: string;
  sharePermille: number;
  victimRow: number;
  victimExpert: number;
}

export interface TelemetryCursor {
  /** Upstream `boot` value; changes across engine restarts. */
  boot?: string | number;
  routeSeq: number;
  eventSeq: number;
  statesHash?: string;
}

export interface TelemetrySnapshot {
  /** Upstream schema `version` field (3 at the verified revision). */
  schemaVersion?: number;
  boot?: string | number;
  model?: string;
  engine?: string;
  sampledAt?: number;
  busy?: boolean;
  stale?: boolean;
  tokensShown?: boolean;
  layers: number[];
  expertsPerLayer?: number;
  physicalLayers?: number;
  totalExperts?: number;
  /** state_names[0..3] = not_loaded | resident | hot | loading */
  stateNames?: string[];
  counts?: Record<string, number>;
  residentPerLayer?: number[];
  arenaSlots?: number;
  spareSlots?: number;
  counters?: Record<string, number>;
  /** Per-row digit strings ('0'..'3'); null upstream means "unchanged". */
  states?: string[] | null;
  statesHash?: string;
  hasDemand?: boolean;
  /** Per-row base-36 demand strings; null when not requested/unsupported. */
  demand?: string[] | null;
  routes: NormalizedRoute[];
  routeSeq: number;
  events: NormalizedResidencyEvent[];
  eventSeq: number;
  eventKinds?: string[];
  rescue?: unknown;
  /** Verbatim upstream JSON, preserved for reproducibility. */
  raw: unknown;
  simulated?: boolean;
}

/** What the recorder attaches to a run. Raw and normalized are both kept. */
export interface TelemetryRecord {
  quality: ObservationQuality;
  correlation: CorrelationQuality;
  correlationNote: string;
  schemaVersion?: number;
  bootStart?: string | number;
  bootEnd?: string | number;
  suspectedRestart: boolean;
  routeSeqRange?: [number, number];
  eventSeqRange?: [number, number];
  gapsDetected: number;
  collectionNotes: string[];
  collectedAt: string[];
  /** Normalized, de-duplicated routes collected inside the run window. */
  routes: NormalizedRoute[];
  events: NormalizedResidencyEvent[];
  /** Raw snapshots, bounded by the collector configuration. */
  rawSnapshots: unknown[];
  /** Latest full snapshot (residency state etc.), if any was collected. */
  latestSnapshot?: TelemetrySnapshot;
  simulated?: boolean;
}
