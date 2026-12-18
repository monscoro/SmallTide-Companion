# Development Status

_Last updated: 2026-12-18 (v0.1.0 + live Qwen4 verification & terminal-event
bugfix). Read with `AGENTS.md` and `SCRATCHPAD.md` at session start._

## Current milestone

**M3 complete (MVP code-complete); M4 next.** Repository is in a working,
testable state: `npm run typecheck`, `npm test` (23 tests), `npm run build`,
and `npm run smoke` all pass (verified 2026-12-18).

## Completed functionality

- **M0** — Upstream baseline (`f9173c8` lineage via local `f36f4aa`),
  capability matrix, PR #15 assessment (independent implementation),
  ADRs 0001–0003, upstream gap proposals ST-GAP-001…017 (documented, not filed).
- **M1** — Companion server (`/api/*`, SSE chat with abort propagation,
  loopback security guards, expert-map proxy allowlist), workspace UI
  (chat, capability-gated controls, connection/capability discovery,
  companion expert-map canvas + stock iframe).
- **M2** — Experiment/run model, backend telemetry collector (start-before-
  generation, cursors, dedupe, gap/boot/schema detection, raw+normalized
  retention), JSON persistence + export, replay-without-inference,
  observation-quality + window-only correlation reporting.
- **M3** — Controller jobs: baseline, repeats, parameter sweeps, bounded
  prompt variants; comparison metrics (text variance + routing overlap/
  entropy) in UI and API; reproducibility provenance (requested vs.
  server-default-source vs. unknown).

## Incomplete functionality

- **M4**: recorded-run expert-map timelines, shared selection sync across
  panels beyond live expert picking, routing-difference map, output-segment
  alignment views (must show alignment uncertainty).
- **M5**: routing feature extraction → PCA *Routing Pattern Space*,
  variance distributions, routing-oriented prompt exploration workflow.
- **M6 remainder**: live verification campaign, example experiment pack,
  release tagging ritual.

## Verified upstream capabilities

- **Source-verified** (upstream source read 2026-12-18): endpoints, SSE
  shapes, per-flavour sampling support (incl. seed only on Qwen4),
  expert-map schema v3 (full + compact), ring bounds (256 routes/8192 events),
  token-text loopback rule, GLM-5 expert-map absence.
- **Mock-verified**: companion behaviour against deterministic simulated
  upstream (unit/integration/smoke all green).
- **Runtime-verified (Qwen4, 2026-12-18 @ 127.0.0.1:7606)**: health/models
  shapes, profile detection, SSE streaming incl. split terminal events
  (finish/usage/[DONE] — caught a real recorder bug, fixed + regression
  test), expert-map v3 live (40×256, k=8, compact, states_hash, token text
  on loopback, decoded_tokens/prefill), temperature range loud-400,
  abort→idle plateau, collector quality `observed` with 0 gaps on short
  runs, replay/compare/export against live recordings. Seed determinism
  explicitly **not** observed (same seed → different outputs).
- **Still not runtime-verified:** Inkling-2 + GLM-5 flavours, non-loopback
  token visibility, ring-overflow rates, polling overhead (see
  CAPABILITY_MATRIX backlog).

## Known limitations

- Correlation is window-only (ST-GAP-001); contamination by other engine
  clients is possible and stated on every run.
- Polling (250 ms default) vs. 256-entry route ring: gaps are detected and
  reported, not hidden; polling overhead on inference is unmeasured.
- GLM-5: telemetry unsupported upstream → runs record quality `unsupported`.
- Effective settings are never server-acknowledged (ST-GAP-009); provenance
  is source-based. Determinism is never promised from seed alone.
- Storage is a single JSON document (ADR-0003); fine at MVP scale.
- Chat path is text-only in the MVP (no tools/vision forwarding).

## Blockers

- None for development. Live verification needs a running stock SmallTide
  (any flavour) reachable from the companion host.

## Test status (2026-12-18)

- `npm run typecheck` — pass (server + UI).
- `npm test` — 7 files, **24 tests pass** (unit: SSE, normalization,
  collector, analysis, store, recorder terminal-merge regression;
  integration: companion ↔ mock upstream incl. recording,
  replay-no-inference, repeat job, compare, export, origin guard).
- `npm run build` — pass (tsc + Vite).
- `npm run smoke` — 12/12 PASS against `--mock` (UI, API, recorded stream,
  repeat, export, stock proxy).
- **Live Qwen4 verification** @ 127.0.0.1:7606 — 23/25 scripted checks pass
  (2 "failures" were model behaviour: budget consumed by reasoning), plus
  post-fix recorded run confirming `finishReason`/`usage` preservation.
  Experiment "live-verification qwen4 :7606" (4 runs) is in `data/store.json`.
- `../SmallTide` untouched (clean tree; only API usage, no modifications).

## Next recommended task

1. **M4 slice 1:** recorded-run timeline in the expert-map panel —
   select a run, scrub its recorded routes (shared `WorkspaceSelection`),
   with the window-correlation caveat rendered next to the canvas.
   (Live Qwen4 recordings from the verification pass are ready-made fixtures.)
2. Remaining live backlog when servers are available: Inkling-2/GLM-5 pass,
   ring-overflow rates, controlled polling-overhead A/B.
