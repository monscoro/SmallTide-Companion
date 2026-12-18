# Changelog

All notable changes to SmallTide Companion are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versioning
is the companion's own (independent of SmallTide's).

## [Unreleased]

### Added

- **M5 slice 2 — Routing Pattern Space** (`src/analysis/pca.ts` +
  `src/experiments/pattern-space.ts`): deterministic centered PCA over
  dense layer×expert share vectors on one common grid (N×N Gram solve,
  exact reconstruction with all components, bounded by d and n−1). A fit
  is persisted per experiment (`patternSpaceFits` in the store, one space
  per experiment: grid, fitted run ids, excluded runs with reasons,
  eigenvalues, variance ratios, mean and axes) so later runs are projected
  into the same space. API: `GET`/`POST /api/experiments/:id/pattern-space`
  (pure reads; runs on other grids or without routing are excluded with a
  stated reason, never silently compared). UI: new "Pattern space" tab under
  Inspect with a PC1/PC2 scatter (filled = fitted, hollow = projected later,
  red ring = non-completed), explained-variance bars, clickable point list
  and a fit/refit button. Labelled as a projection of observed patterns,
  not the model's latent space.
- Startup reconciliation: runs left `running` by a previous companion
  process are marked `failed` (`cancelledVia: "companion-restart"`) with an
  explicit reason instead of staying "running" forever (a real stuck run
  from the crash window was found in the live store this way).
- **M5 slice 1 — routing feature extraction** (`src/analysis/features.ts`,
  pure): per-(layer, expert) mean routing share, per-layer diversity
  (coverage, entropy), within-layer expert co-occurrence with Jaccard,
  missed-pick accounting, a dense row-major share vector over a common grid
  (input of the later PCA fit) and run↔run routing similarity (cosine, mean
  per-layer total-variation distance, layer/overall Jaccard). Window
  completeness is stated (`windowComplete`), nothing recorded yields
  unknown (null) rather than zero. Exposed as a pure read via
  `GET /api/runs/:id/routing-features` (`?vector=1` adds the dense vector);
  the compare response gained `routingSimilarity`. No UI yet.
- Guided workflow in the Experiments panel: a persistent
  **Compose → Freeze → Run → Inspect stepper** with done/current states,
  a contextual “Next: …” hint and click-to-jump; the four run modes
  (Baseline, Repeat, Sweep, Prompt variants) are now **interactive cards**
  with planned-run badges and click-to-open options (one open at a time);
  inspection is organized in **Runs / Replay / Compare tabs** (table rows
  and progress chips jump to Replay, starting a job switches to Runs).
  New typed `chat.updated` workspace event drives the stepper.
- Job feedback everywhere: freeze button/banner feedback, a progress card
  for baseline/repeat/sweep/variant jobs (bar, counts, current step,
  elapsed, clickable run chips, live table updates, stop-after-current-run).
- Visual sweep builder: min/max/step + trials with a live tick preview and
  run-count estimate replaces the comma-separated value list.
- Compare view is now directly left/right: synchronized scrolling columns
  for A and B with optional word-diff highlighting (only-in-A / only-in-B),
  plus per-side reasoning details.
- Generation Controls moved into the Experiments panel (they are the
  experiment settings; the chat links down to them). Web research tools
  gained visible helper text (hover titles per tool) and per-tool toggles
  (`web_search`/`web_fetch` default on, `research_request` default off),
  persisted in the browser.
- Generation Controls expanded: reasoning budget (Qwen4), cache-prompt
  toggle and stop sequences — all capability-gated like the existing fields
  (unsupported values are never sent upstream).
- Opt-in **web research tools** (`--webtools` / `STC_WEB_TOOLS=1`): chat can
  offer `web_search`, `web_fetch` and `research_request`
  (Wikipedia/arXiv/HackerNews); calls execute server-side with SSRF guards
  (public IPs only, no redirects, timeouts/caps) and loop back into the
  conversation. Default off; tool exchanges are not recorded into
  experiments (live external data cannot be frozen honestly).
- **Settings presets** in the Experiments panel (left sidebar): six built-ins
  (read-only) plus your own presets — apply to the Generation controls,
  save the current controls under a new name, update or delete your own.
  Persisted server-side with the experiment store.
- **Preset scopes + collapsibles**: presets now carry a scope — *Generation*
  (also manageable from a bar in the Generation Controls panel; applies to
  chat controls) and *Experiments* (sidebar tabs; applying one sets the
  freeze/job baseline, decoupled from later control tweaks, with a clear
  button). Three experiment built-ins added (9 total, migrated into
  existing stores). Preset areas and the Capabilities panel are collapsible
  with persisted open/closed state.
- **M4 slice 1 — recorded-run timeline** in the expert-map panel: switch the
  map source from *Live telemetry* to a *Recorded run*, scrub through its
  recorded routes (prev/next + slider, single-pass or cumulative view),
  see per-route picks/missed cells with seq/pos/token context, and keep the
  window-only correlation caveat in-panel. Selecting a run in Experiments
  loads it here too (shared selection state); scrubbing emits timeline/token
  selection events. No live engine needed while scrubbing.
- **M4 slice 2 — two-run timeline comparison**: pick a comparison run B and
  scrub both recordings together (synced by *relative* position, or B
  independently), switch between difference map (both / only-A / only-B /
  missed), side-by-side frames and A/B-only views, and read the per-frame
  pick-set Jaccard next to the caveats. Different grid dimensions fall back
  to side-by-side with an explicit note instead of a fake overlay.
- **M4 slice 3 — output alignment (completes M4)**: the recorder now stores
  ordered output `segments` (reasoning/content emission order). The timeline
  estimates the output character position for the current route by relative
  progress — with an explicit ± one-route-step uncertainty band, segment
  context and a snippet window. Older runs without segments use an assumed
  reasoning-before-content order, labelled as such. No exact alignment is
  claimed (window-only correlation; see ST-GAP-001/002).

### Fixed

- A job (repeat / sweep / prompt variants) no longer reports `completed`
  when its runs failed. The recorder records a failed run and returns it
  instead of throwing, so the controller used to count it as done and keep
  firing steps at a dead upstream (e.g. after a SmallTide crash, issue
  #18). Now the first non-completed run ends the job as `failed` (or
  `cancelled` if stop was requested) with the run label and error, and no
  further steps start. Regression test with an injected upstream failure.
- The connection indicator re-checks upstream every 10 s (it only updated
  on Connect/Refresh before), so a crashed engine turns the header red
  without manual action. A changed upstream `boot` value now shows an
  explicit "engine restarted" note in the expert-map panel instead of
  silently resetting the live counters.
- Freezing an experiment now includes a not-yet-sent chat draft prompt as
  the final user message (previously only already-sent history was frozen,
  so a clean single-prompt variance study required a throwaway generation).
  Freezing with no prompt at all is now rejected with a hint.
- Recorder no longer loses `finishReason`/`usage`: live Qwen4 streams split
  terminal events across chunks (finish chunk, usage chunk, `[DONE]`), and
  the trailing bare done event used to null out the real values. Fixed by
  merging terminal events (null never overwrites real) + regression test.

### Verified

- Live verification against a stock Qwen4-35B-A3B server (:7606): expert-map
  v3 (compact routes, states-hash elision, loopback token text), SSE
  reasoning/content flow, loud temperature validation (400), abort→idle
  behaviour, collector reaching `observed` quality with zero gaps on short
  runs. Same-seed outputs still differed — determinism is not claimed.
  Details: `docs/compatibility/CAPABILITY_MATRIX.md` (Live verification).

## [0.1.0] — 2026-12-18 — M0–M3 MVP

First working release: investigation foundation + minimal working companion
+ recorded experiments + controlled variance (Startup milestones M0–M3).

### Added

- **Phase 0 (M0):** verified upstream baseline (`f9173c8` lineage), capability
  matrix, PR #15 reuse assessment (independent implementation, ADR-0002),
  structured upstream gap backlog (ST-GAP-001…017, none filed).
- **Engine adapters (M0/M1):** normalized `EngineAdapter` contract with
  explicit supported/unsupported/unknown capabilities; SmallTide HTTP/SSE
  adapter with per-flavour source-verified profiles (seed/top-k/thinking-temp
  differences handled by *not sending* unsupported fields); deterministic,
  clearly-labelled mock adapter for GPU-free development/tests.
- **Companion server (M1):** loopback-only Node server serving the UI and
  `/api/*` (health, capabilities, config, runtime, telemetry/latest),
  streaming chat with abort propagation, stock expert-map proxy allowlist
  (`/expert-map`, `/v1/expert-map`), Host/Origin + upstream-URL guards.
- **Workspace UI (M1):** chat with capability-gated controls, connection
  status, companion expert-map canvas (residency/frequency) + stock iframe,
  capabilities table.
- **Recorded experiments (M2):** experiment/run data model with frozen
  inputs, requested vs. effective settings provenance, backend telemetry
  collector (cursors, dedupe, gap/restart/schema detection, raw+normalized
  retention), replay without inference, JSON export, delete.
- **Controlled variance (M3):** baseline runs, repeats, parameter sweeps,
  bounded prompt variants as sequential server-side jobs; text comparison
  (edit similarity, token Jaccard, bigram overlap, first divergence) and
  routing overlap/entropy summaries in the UI.
- Tests: 23 unit/integration tests (SSE fragmentation, telemetry
  normalization incl. compact routes, collector gap/boot handling, store
  persistence, full companion↔mock-upstream integration) + mock smoke walk.

### Known limitations (see docs/DEVELOPMENT_STATUS.md)

- Real-upstream runtime verification pending (profiles are source-verified;
  no live SmallTide was reachable during baseline verification).
- GLM-5 flavour: no expert-map telemetry upstream → panel reports unsupported.
- Run↔route correlation is window-only (no upstream request id yet).
- M4 (interactive expert map timelines) and M5 (routing-pattern PCA space)
  are roadmap items, not yet implemented.
