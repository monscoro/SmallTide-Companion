# System Overview

SmallTide Companion is an independent local application that sits **beside**
an unmodified SmallTide server and talks to it over HTTP/SSE/JSON only.
It never patches, forks, instruments, or embeds the inference engine
(Startup §§3.1, 4, 17). If a capability is missing upstream, the companion
degrades gracefully and records a gap (`docs/upstream/`).

```text
┌──────────────────────── SMALLTIDE COMPANION (this repo) ────────────────────────┐
│                                                                                  │
│  Browser workspace (src/ui, built by Vite → dist/)                               │
│    Chat ──────────────┐                                                          │
│    Expert Map ────────┼── shared WorkspaceSelection + typed events              │
│    Controls ──────────┘    (src/contracts/events.ts, no DOM cross-talk)          │
│    Experiments / Compare / Capabilities panels                                   │
│                              │ fetch /api/* (same-origin, SSE for chat)          │
│  Companion server (src/server, node:http, zero runtime deps)                   │
│    ├─ /api/chat/stream ──► RunRecorder ──► EngineAdapter.generate()              │
│    │                            │                                                │
│    │                            └─► TelemetryCollector (backend polling,        │
│    │                                independent of tab visibility)               │
│    ├─ /api/experiments|runs|jobs ──► ExperimentController (repeat/sweep/         │
│    │    variants, sequential) ──► RunRecorder                                    │
│    ├─ /api/telemetry/latest, /api/capabilities, /api/runtime, /api/health        │
│    ├─ proxy allowlist: GET /expert-map + GET /v1/expert-map (stock page)        │
│    └─ JsonExperimentStore (data/store.json, versioned, atomic writes)           │
│                              │ HTTP / SSE / JSON                                │
└──────────────────────────────┼───────────────────────────────────────────────────┘
                               ▼
                 UNMODIFIED SMALLTIDE  (e.g. http://127.0.0.1:8000)
                 chat completions · models/health · expert-map telemetry
```

## Layers and key contracts

| Layer | Location | Responsibility |
|---|---|---|
| Contracts | `src/contracts/` | Engine adapter interface, capability states, telemetry + experiment data model, workspace events. No I/O. |
| Adapters | `src/adapters/` | `EngineAdapter` implementations: `SmallTideAdapter` (real HTTP/SSE), `MockEngineAdapter` (deterministic, labelled SIMULATED). Capability profiles per flavour in `capabilities.ts`. |
| Telemetry | `src/telemetry/` | `normalizeExpertMap` (v3 full + compact routes) and the backend `TelemetryCollector` (cursors, dedupe, gap/boot/schema detection). |
| Experiments | `src/experiments/` | `RunRecorder` (one measured generation → one persisted `ExperimentRun`), `ExperimentController` (baseline/repeat/sweep/prompt-variant jobs), `JsonExperimentStore`. |
| Analysis | `src/analysis/` | Pure, offline metrics over recorded runs: output variance (`variance.ts`), routing overlap/entropy (`routing.ts`). No live engine needed. |
| Server | `src/server/` | HTTP app: API, SSE chat streaming with abort propagation, static UI, stock-page proxy allowlist, security guards (loopback bind, Host/Origin checks, upstream URL validation). |
| UI | `src/ui/` | Vanilla-TS workspace: chat, capability-gated controls, companion expert-map canvas + stock iframe, experiments/runs/compare, capabilities table. Shared selection via `CompanionState` + `WorkspaceEvents`. |

## One recorded run, end to end

1. User freezes input + baseline settings → `Experiment` (immutable input).
2. A run starts in the companion server: the **telemetry collector starts
   polling before generation** (cursor `since=0` on first contact, then
   incremental), the adapter streams the request upstream, and SSE events
   are forwarded to the browser unbuffered.
3. Collector polls continue during generation; a final poll runs after
   termination/abort. Raw snapshots are kept verbatim (bounded count);
   routes/events are normalized and de-duplicated by `(boot, seq)`.
4. The recorder persists one `ExperimentRun`: exact frozen input, requested
   settings, effective settings with per-field provenance (requested /
   server-default-source / unknown — never "acknowledged", because upstream
   does not echo them), streamed output + reasoning text, timings, and the
   `TelemetryRecord` (quality, correlation = `window-only`, gaps, suspected
   restarts, notes).
5. Replay reads the record only (`inferenceTriggered: false`). Comparison is
   computed from records. Export dumps experiment + runs as versioned JSON.

Epistemic rules baked into the data model: missing ≠ zero, unknown ≠ negative,
window correlation is labelled as such, routing shares are top-k observations
(not contributions), emitted reasoning text is not hidden state.

## Configuration

All loopback by default; both ports/addresses configurable.

| Setting | Env / flag | Default |
|---|---|---|
| Companion port | `--port` / `STC_PORT` | `8080` |
| Companion bind host | `--host` / `STC_HOST` | `127.0.0.1` |
| Upstream SmallTide | `--upstream` / `STC_UPSTREAM_URL` / `SMALLTIDE_BASE_URL` | `http://127.0.0.1:8000` |
| Mock mode | `--mock` / `SMALLTIDE_COMPANION_MOCK=1` | off |
| Data directory | `--data` / `STC_DATA_DIR` | `./data` |
| Telemetry poll interval | `STC_POLL_MS` | `250` |
| Upstream API key (server-side only) | `STC_UPSTREAM_API_KEY` | unset |
| Non-loopback bind opt-in | `STC_ALLOW_NONLOOPBACK=1` | off (refused) |

The upstream URL can also be changed at runtime from the UI
(`POST /api/config`, loopback-guarded, validated; mock mode refuses).

## Explicit non-goals (MVP)

- No upstream mutations (no `/v1/tide/config`, overlay reload, host jobs,
  debug endpoints) — read + record only.
- No tools/vision forwarding in the MVP chat path, no fake hidden-state or
  intervention features (documented future capabilities, Startup §17).
- No Docker/Kubernetes/cloud, no external databases or LLM APIs. Works
  offline once installed; mock mode needs neither GPU nor weights.
