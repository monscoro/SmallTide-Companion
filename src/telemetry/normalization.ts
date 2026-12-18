/**
 * Normalization of upstream `/v1/expert-map` JSON (schema version 3 at the
 * verified revision) into companion telemetry contracts. Pure functions —
 * the raw payload is always retained by the caller.
 *
 * Route shapes upstream:
 *  - full:    {seq, age_ms, lane, pos, token, k, experts[], share[], missed}
 *             experts/share are flat [layerRow * k + pick]; share/missed in
 *             thousandths / '0'|'1' digits.
 *  - compact: {seq, age_ms, lane, pos, token, k, p} where `p` is base64 of
 *             2 bytes per pick: [expert_u8, (missed<<7) | share_0_127]
 *             (only when experts_per_layer <= 256).
 */

import type {
  NormalizedPick,
  NormalizedResidencyEvent,
  NormalizedRoute,
  TelemetryCursor,
  TelemetrySnapshot,
} from "../contracts/telemetry.js";

type Raw = Record<string, unknown>;

function asRecord(v: unknown): Raw {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {};
}
function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
function asStringArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.map((x) => (typeof x === "string" ? x : ""));
}

export function decodeCompactPicks(b64: string): Array<{ expert: number; sharePermille: number; missed: boolean }> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const out: Array<{ expert: number; sharePermille: number; missed: boolean }> = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const expert = bytes[i];
    const flags = bytes[i + 1];
    out.push({
      expert,
      missed: (flags & 0x80) !== 0,
      // share was quantized to 0..127 of 0..1 → back to thousandths.
      sharePermille: Math.round(((flags & 0x7f) / 127) * 1000),
    });
  }
  return out;
}

function normalizeRoute(raw: unknown, layers: number[]): NormalizedRoute | null {
  const r = asRecord(raw);
  const seq = asNumber(r.seq);
  if (seq === undefined) return null;
  const k = asNumber(r.k) ?? 0;
  const picks: NormalizedPick[] = [];
  const push = (flatIndex: number, expert: number, sharePermille: number, missed: boolean) => {
    const layerRow = k > 0 ? Math.floor(flatIndex / k) : 0;
    picks.push({ layerRow, layer: layers[layerRow], expert, sharePermille, missed });
  };
  if (typeof r.p === "string") {
    try {
      decodeCompactPicks(r.p).forEach((p, i) => push(i, p.expert, p.sharePermille, p.missed));
    } catch {
      // Malformed compact payload: keep the route shell, no picks invented.
    }
  } else if (Array.isArray(r.experts)) {
    const shares = Array.isArray(r.share) ? r.share : [];
    const missed = typeof r.missed === "string" ? r.missed : "";
    r.experts.forEach((ex, i) => {
      if (typeof ex !== "number") return;
      push(i, ex, asNumber(shares[i]) ?? 0, missed[i] === "1");
    });
  }
  // Upstream JSON carries the DECODED token text (string) or null — the raw
  // token id stays internal to the engine. Only loopback peers receive text.
  const tokenText = typeof r.token === "string" ? r.token : null;
  return {
    seq,
    ageMs: asNumber(r.age_ms),
    lane: asNumber(r.lane),
    pos: asNumber(r.pos),
    tokenId: null,
    tokenText,
    k: k || undefined,
    picks,
  };
}

function normalizeEvent(raw: unknown, layers: number[], kinds: string[]): NormalizedResidencyEvent | null {
  if (!Array.isArray(raw) || raw.length < 6) return null;
  const [seq, ageMs, row, expert, kind, share, victimRow, victimExpert] = raw as unknown[];
  if (typeof seq !== "number" || typeof row !== "number") return null;
  const kindNum = typeof kind === "number" ? kind : -1;
  return {
    seq,
    ageMs: typeof ageMs === "number" ? ageMs : undefined,
    layerRow: row,
    layer: layers[row],
    expert: typeof expert === "number" ? expert : -1,
    kind: kindNum,
    kindName: kinds[kindNum],
    sharePermille: typeof share === "number" ? share : 0,
    victimRow: typeof victimRow === "number" ? victimRow : -1,
    victimExpert: typeof victimExpert === "number" ? victimExpert : -1,
  };
}

export function normalizeExpertMap(rawInput: unknown): TelemetrySnapshot {
  const raw = asRecord(rawInput);
  const layers = Array.isArray(raw.layers)
    ? (raw.layers.filter((x): x is number => typeof x === "number"))
    : [];
  const eventKinds = Array.isArray(raw.event_kinds)
    ? raw.event_kinds.map((x) => (typeof x === "string" ? x : ""))
    : [];
  const routesRaw = Array.isArray(raw.routes) ? raw.routes : [];
  const eventsRaw = Array.isArray(raw.events) ? raw.events : [];
  const routes = routesRaw
    .map((r) => normalizeRoute(r, layers))
    .filter((r): r is NormalizedRoute => r !== null);
  const events = eventsRaw
    .map((e) => normalizeEvent(e, layers, eventKinds))
    .filter((e): e is NormalizedResidencyEvent => e !== null);
  return {
    schemaVersion: asNumber(raw.version),
    boot: (raw.boot as string | number | undefined) ?? undefined,
    model: typeof raw.model === "string" ? raw.model : undefined,
    engine: typeof raw.engine === "string" ? raw.engine : undefined,
    sampledAt: asNumber(raw.sampled_at),
    busy: typeof raw.busy === "boolean" ? raw.busy : undefined,
    stale: typeof raw.stale === "boolean" ? raw.stale : undefined,
    tokensShown: typeof raw.tokens_shown === "boolean" ? raw.tokens_shown : undefined,
    layers,
    expertsPerLayer: asNumber(raw.experts_per_layer),
    physicalLayers: asNumber(raw.physical_layers),
    totalExperts: asNumber(raw.total_experts),
    stateNames: Array.isArray(raw.state_names) ? asStringArray(raw.state_names) ?? undefined : undefined,
    counts: asRecord(raw.counts) as Record<string, number>,
    residentPerLayer: Array.isArray(raw.resident_per_layer)
      ? (raw.resident_per_layer.filter((x): x is number => typeof x === "number"))
      : undefined,
    arenaSlots: asNumber(raw.arena_slots),
    spareSlots: asNumber(raw.spare_slots),
    counters: asRecord(raw.counters) as Record<string, number>,
    states: raw.states === null ? null : asStringArray(raw.states),
    statesHash: typeof raw.states_hash === "string" ? raw.states_hash : undefined,
    hasDemand: typeof raw.has_demand === "boolean" ? raw.has_demand : undefined,
    demand: raw.demand === null || raw.demand === undefined ? null : asStringArray(raw.demand),
    routes,
    routeSeq: asNumber(raw.route_seq) ?? routes[routes.length - 1]?.seq ?? 0,
    events,
    eventSeq: asNumber(raw.event_seq) ?? events[events.length - 1]?.seq ?? 0,
    eventKinds,
    rescue: raw.rescue,
    raw: rawInput,
  };
}

/** Build the upstream query for an incremental poll (Ask::parse upstream). */
export function buildExpertMapQuery(cursor?: TelemetryCursor): string {
  const params = new URLSearchParams();
  if (cursor) {
    if (cursor.routeSeq > 0) params.set("since", String(cursor.routeSeq));
    if (cursor.eventSeq > 0) params.set("events_since", String(cursor.eventSeq));
    if (cursor.statesHash) params.set("states_hash", cursor.statesHash);
  }
  params.set("demand", "1");
  params.set("routes", "1");
  const q = params.toString();
  return q ? `?${q}` : "";
}
