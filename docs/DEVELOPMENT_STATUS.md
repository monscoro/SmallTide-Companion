# Development Status

_Last updated: 2026-12-18 (v0.1.0 + live Qwen4 verification & terminal-event
bugfix + M4 complete). Read with `AGENTS.md` and `SCRATCHPAD.md` at
session start._

## Current milestone

**M5 complete (slices 1–2).** Repository is in a working,
testable state: `npm run typecheck`, `npm test` (17 files,
109 tests), `npm run build`, and `npm run smoke` (30 checks) all pass
(verified 2026-12-18, incl. live against Qwen4 :7606).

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
- **M4 slice 1** — Recorded-run timeline in the expert-map panel: source
  switch Live/Recorded, run picker (grouped by experiment), prev/next +
  scrubber + cumulative toggle over a run's normalized routes, per-route
  picks/missed rendering, correlation caveat rendered in-panel, shared
  selection sync (`run.selected` from Experiments loads the same run here;
  scrubbing emits `timeline.positionChanged`/`token.selected`).
  Pure helpers in `src/analysis/timeline.ts` (unit-tested).
- **M4 slice 2** — two-run timeline comparison: optional run B with sync by
  *relative* position (absolute indexes across different-length, window-only
  recordings would fake alignment), difference map (both/only-A/only-B/
  missed cell classes, cumulative-aware), side-by-side frames, A/B-only
  views, per-frame pick-set Jaccard in the label, separate B scrubber when
  sync is off. Grid-dimension mismatch falls back to side-by-side with an
  explicit note (no fake overlay).
- **M4 slice 3** — output alignment for run A: recorder now persists ordered
  output `segments` (reasoning/content emission order); the timeline maps a
  route position to an *approximate* output character position by relative
  progress, with a ± one-route-step uncertainty band, segment context, and
  a text snippet window. Older runs without segments fall back to an
  explicitly labelled assumed order (reasoning before content). No exact
  token alignment is claimed anywhere (see ST-GAP-001/002).
- **Post-M4 additions (2026-12-18)**: Generation Controls expanded
  (reasoning budget, cache-prompt, stop sequences — capability-gated,
  never sent when unsupported, wire-tested per profile); opt-in
  **web research tools** (`--webtools`, default off): server-side
  `web_search`/`web_fetch`/`research_request` with SSRF guards + a chat
  tool-call loop (live-verified against Qwen4: search→fetch→answer;
  tool exchanges are deliberately not recorded into experiments);
  **settings presets** (6 built-ins + own, CRUD via `/api/presets`,
  sidebar in Experiments, apply/save/update/delete).
- **Preset scopes + collapsibles (2026-12-18)**: presets carry
  `scope: generation|experiment` (+3 experiment built-ins, migrated into
  existing stores). Generation presets are also manageable from a
  collapsible bar in the Generation Controls; Experiments sidebar gained
  Generation/Experiments tabs + collapse. Applying an experiment preset
  sets a persisted baseline override used for freezing and
  repeat/sweep/variant jobs (clearable in-panel), independent of later
  control tweaks. Capabilities panel is collapsible (persisted).
- **M5 slice 2 — Routing Pattern Space (2026-12-18)**: centered PCA over
  share vectors on a common grid; deterministic Jacobi eigen-solve via the
  Gram matrix. One persisted fit per experiment; later runs project into it;
  runs on other grids / without routing are excluded with a reason. Inspect
  tab with scatter, variance bars and point list. *Verification:* 11 PCA
  unit tests (known eigenpairs, orthonormal axes, exact reconstruction,
  determinism/order invariance, no NaN for identical vectors), integration
  (fit → persisted re-read → late run projected `inFit: false` → 400 without
  runs), smoke. Real data (read-only, in memory): on "Selbstaufkunft-Varianz"
  (9 runs, 40×256) PC1 explains 88.1% and separates repeat/baseline runs
  from the temperature-0.1 sweep runs; fit takes ~1.5 s for 9 runs.
- **Upstream crash resilience (2026-12-18, issue #18)**: after a SmallTide
  crash (HIP 719, GPU context lost) and restart, checked what it means for
  the companion. *Data:* all 14 recorded runs come from the pre-crash boot,
  are completed, and none is flagged failed or suspected-restart — no
  measurement was damaged. *Bug found + fixed:* a job counted failed runs
  as done and reported `completed` at the end (it would have fired every
  remaining step at the dead upstream); now the first failed run ends the
  job as `failed` (or `cancelled` when stop was requested) with label +
  error, proven red→green by an integration test with an injected 500.
  *UI:* the connection indicator re-checks every 10 s, and a changed
  upstream `boot` shows an "engine restarted" note in the expert-map panel.
  *Verification:* mock-integration (test), bundle-check live on :8080; the
  header turning red was not exercised in a real browser (no automation).
- **M5 slice 1 — routing feature extraction (2026-12-18)**: pure module
  `src/analysis/features.ts` — per-cell mean routing shares, per-layer
  coverage/entropy, within-layer co-occurrence (Jaccard), missed picks,
  dense share vector over a common grid, and run↔run similarity (cosine,
  mean per-layer total-variation distance, layer/overall Jaccard).
  `windowComplete` states whether unobserved experts may be read as
  absent; an empty recording yields unknown (null), never zero.
  API: `GET /api/runs/:id/routing-features` (pure read) and
  `routingSimilarity` in the compare response. No UI yet (slice 2).
  *Verification:* unit (hand-built exact cases; mock-engine routes;
  committed live Qwen4 fixture `tests/fixtures/live-qwen4-routes.json`,
  token text removed, cross-checked against an independent Python
  computation), mock-integration, and real-upstream-data: run against the
  14 recorded live Qwen4 runs on :8080. Observed there: baseline/repeat
  runs vs. sweep runs separate clearly by per-layer distance (0.00–0.04 vs.
  0.11–0.13) and layer Jaccard (0.985–1.000 vs. 0.785–0.799), while cosine
  stays at 0.987–1.000 for every pair — dominated by experts routed in
  nearly every pass (e.g. layer 35 / expert 247, share ≈ 0.33). Cosine must
  therefore not be used as the separating measure.
- **Guided workflow redesign (2026-12-18)**: Experiments panel restructured
  around a visible 4-step stepper (Compose → Freeze → Run → Inspect) with
  done/current/pending states, a contextual “Next:” hint and click-to-jump;
  run modes became four cards (Baseline/Repeat/Sweep/Variants) with
  planned-run badges and one-open-at-a-time option bodies; inspection
  uses Runs / Replay / Compare tabs (table rows and job chips jump to
  Replay, starting a job switches to Runs to watch the table fill).
  New typed `chat.updated` event (contracts/events + chat.ts).
- **Job feedback + sweep builder (2026-12-18)**: Freeze gives immediate
  button/banner feedback; baseline/repeat/sweep/variants show a prominent
  progress card (bar, counts, current step label, elapsed, run chips,
  live-inserted table rows, stop-after-current-run via job cancel).
  Sweep is now a range builder (min/max/step + trials) with a live visual
  tick preview and run-count estimate (pure `buildSweepValues`, bounded
  server-side to 50 values/job) instead of a comma list.
- **Compare left/right (2026-12-18)**: Experiments compare renders A left /
  B right with synchronized proportional scrolling and optional word-diff
  highlighting (LCS; only-in-A red, only-in-B green — presentational, not
  a quality judgment), plus per-side reasoning details. Bounded DP with
  plain-text fallback for very large outputs.
- **Layout + webtools UX polish (2026-12-18)**: Generation Controls moved
  into the Experiments panel (same settings serve chat + experiments; chat
  links down). Webtools gained an on-page info text with hover titles per
  tool and per-tool toggles (`research_request` separately switchable,
  default off; `web_search`/`web_fetch` default on; selections persisted;
  empty selection sends without tools and says so).

## Incomplete functionality

- **M4 is complete.** Remaining alignment *fidelity* limits are upstream
  gaps (ST-GAP-001 request ids, ST-GAP-002 token ids) — the view stays
  relative-progress-only until those exist. Deeper cross-panel highlighting
  (e.g. timeline ↔ run-detail text) can be revisited in M5 polish.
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
- `npm test` — 17 files, **109 tests pass** (unit: SSE incl. tool_calls,
  normalization, collector, analysis, timeline/compare/alignment helpers,
  routing features (hand-built, mock engine, live Qwen4 fixture),
  PCA (known eigenpairs, reconstruction, determinism), sweep ranges, word diff,
  wire-settings gating per profile, webtools SSRF/parsing/execution with
  fake fetch, store, recorder terminal-merge + segments, presets;
  integration: companion ↔ mock upstream incl. recording,
  replay-no-inference, routing features, repeat job, job failure stops
  the job, pattern space fit/persist/project, compare, export,
  preset CRUD, tools-disabled 403, origin guard).
- `npm run build` — pass (tsc + Vite).
- `npm run smoke` — 30/30 PASS against `--mock` (incl. timeline/compare/
  alignment/webtools-toggle/presets presence, routing features, pattern-space
  fit + persisted re-read, tools-off 403, presets seeded).
- **Live webtools loop @ Qwen4 (:7606, --webtools)**: web_search and
  Wikipedia returned real results; private-target fetch refused; full loop
  search→fetch(releases.rs, 12k chars)→answer with citation completed.
  (One live bug found+fixed along the way: IPv6 global-unicast regex.)
- **Live Qwen4 verification** @ 127.0.0.1:7606 — 23/25 scripted checks pass
  (2 "failures" were model behaviour: budget consumed by reasoning), plus
  post-fix recorded run confirming `finishReason`/`usage` preservation.
  Experiment "live-verification qwen4 :7606" (4 runs) is in `data/store.json`.
- `../SmallTide` untouched (clean tree; only API usage, no modifications).

## Next recommended task

1. **M5 idea left over:** routing-oriented prompt exploration (Startup §22 E)
   — the pattern space is now in place to drive it. Also worth deciding:
   whether Pattern space should stay under Inspect or be promoted to a
   fifth "Analyze" stepper step once it is used more.
2. **Fit performance:** a 9-run fit on 40×256 takes ~1.5 s (Gram O(n²d) plus
   vector building); fine for now, optimise only if experiments grow.
3. Remaining live backlog when servers are available: Inkling-2/GLM-5 pass,
   ring-overflow rates, controlled polling-overhead A/B.
4. **Store growth:** `data/store.json` is ~440 MB with 14 recorded runs
   (raw snapshots retained per run); a single run read costs ~0.3 s. Not a
   correctness problem, but retention/compaction should be decided before
   larger experiment series.
