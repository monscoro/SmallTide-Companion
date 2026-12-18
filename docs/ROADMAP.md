# Roadmap

Milestone definitions follow `Companion-Startup.md` §22. Each milestone must
leave the repo working and testable.

| Milestone | Scope | Status |
|---|---|---|
| **M0** Investigation & foundation | Verified upstream baseline, capability matrix, license assessment, adapter contracts, mock engine, architecture docs | ✅ Done 2026-12-18 (`UPSTREAM_BASELINE.md`, `CAPABILITY_MATRIX.md`, ADR-0001/0002) |
| **M1** Working companion | Local server, connection mgmt, streaming chat, supported sampling controls, stock expert-map access, combined workspace, basic tests | ✅ Done 2026-12-18 (v0.1.0; mock-verified + integration-tested, live-runtime verification pending) |
| **M2** Recorded experiments | Experiment/run model, independent telemetry collection, persistent recording, replay, quality reporting, export | ✅ Done 2026-12-18 (v0.1.0) |
| **M3** Controlled variance | Repeat generation, parameter sweeps, prompt comparisons, baseline/variant selection, basic output comparison, reproducibility metadata | ✅ Done 2026-12-18 (v0.1.0) |
| **M4** Interactive expert map | Companion-owned routing viz over recorded runs, shared selection state, expert/layer exploration, timeline sync, run comparisons, honest alignment indicators | ✅ Complete 2026-12-18: recorded-run timeline (offline scrub, cumulative, in-panel caveat, shared-selection sync) + two-run compare (relative sync, difference map, side-by-side, frame Jaccard, grid-mismatch fallback) + output alignment (relative-progress estimate with uncertainty band, recorded segments); alignment fidelity limits tracked as ST-GAP-001/002. |
| **M5** Routing-pattern analysis | Routing feature vectors, similarity/overlap, PCA *Routing Pattern Space* (common fitted projection, persisted config), variance viz, routing-oriented prompt exploration | ✅ Complete 2026-12-18: slice 1 — pure feature extraction (`src/analysis/features.ts`: shares, diversity, co-occurrence, share vector, similarity) + `GET /api/runs/:id/routing-features`, verified against recorded live Qwen4 runs. Slice 2 — `Pattern Space`: centered PCA (`src/analysis/pca.ts`), persisted fit per experiment, later runs projected into it, Inspect tab with scatter + variance bars (`src/experiments/pattern-space.ts`). Verified on real recordings (PC1 88.1% on the variance experiment, separating repeats from the sweep). Naming rule: never "model latent space". Remaining M5 idea (routing-oriented prompt exploration) is backlog. |
| **M6** Documentation & release readiness | Install/compat/security docs, example experiments, limitations, upstream backlog, reproducible build/release | 🔄 Partially done with v0.1.0 (README, security posture, gaps). Remaining: real-runtime verification campaign (see capability matrix backlog), example experiment pack, release tagging process. |

## Acceptance anchors (Startup §23)

- **MVP (M0–M3)**: a user with a compatible unmodified SmallTide can install/
  launch, connect, chat-stream, observe the expert map, freeze prompts,
  generate multiple/varied responses, record responses + routing, replay,
  compare, see unsupported/uncertain capabilities labelled, and export.
  *Code-complete in v0.1.0; final acceptance needs the live verification pass.*
- **Advanced release (M4–M5)**: recorded routing patterns selectable,
  comparable, explorable, and projectable without a live generation.
