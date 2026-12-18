# Upstream Gaps — observed limitations of the stock SmallTide API

> Each entry follows the Startup §18 template (condensed YAML). **Status:
> observed** means verified in upstream source at the baseline revision
> (`f9173c8` lineage, read via local checkout `f36f4aa`, 2026-12-18);
> runtime verification is pending for all entries (see
> `../compatibility/CAPABILITY_MATRIX.md`). None of these proposals have been
> filed upstream — filing requires explicit user authorization (§3.1).
> Companion workarounds below are implemented today; proposals describe the
> minimal engine-boundary interface that would remove the workaround.

---

### ST-GAP-001 — Request correlation id in telemetry

```yaml
id: ST-GAP-001
title: Request id on expert-map routes/events
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/expert_map.rs (route JSON)
  runtime_verification: not yet verified
current_behavior: Routes carry seq/lane/pos/token text but no request id; telemetry is engine-global.
limitation: Companion cannot attribute routes to a specific generation; correlation is time-window-only and other clients contaminate the window.
companion_use_case: Exact run↔routing attribution for recorded experiments.
proposed_minimal_interface: Optional per-request header/field echoed as `request_id` on routes/events (e.g. client-supplied `x-request-id` or server-generated id in JSON responses).
expected_data: request_id string on each route/event record.
scientific_value: Turns association windows into attributable observations; prerequisite for trustworthy per-run routing statistics.
performance_considerations: One string copy per record; negligible.
privacy_considerations: Client-supplied ids must stay opaque (no prompt content).
compatibility_considerations: Additive JSON field; old pollers unaffected.
possible_workaround: Backend collector with window correlation, explicitly labelled (implemented).
priority: P0
acceptance_criteria: A companion run can filter routes by its request id; contamination by a second client is detectable.
```

### ST-GAP-002 — Explicit token ids and position semantics in route JSON

```yaml
id: ST-GAP-002
title: Token id + documented position semantics on routes
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-tide/src/expert_map.rs (MapRoute.token is an id internally), crates/smalltide-cli/src/expert_map.rs (JSON `token` = decoded TEXT or null)
current_behavior: JSON exposes decoded token text (loopback only) but not the token id; the pass's token predicts the FOLLOWING token (upstream doc comments).
limitation: Token↔route alignment is off-by-one by construction and text may be absent (non-loopback), making output-segment↔route views approximate.
companion_use_case: Honest timeline/output-segment alignment views.
proposed_minimal_interface: Add `token_id` (number) beside text; document pos/token phase semantics in the API.
expected_data: token_id per route record.
scientific_value: Removes one layer of alignment ambiguity; enables exact segment mapping once request ids exist.
performance_considerations: Negligible.
privacy_considerations: Ids are less sensitive than text; text exposure rules unchanged.
compatibility_considerations: Additive field.
possible_workaround: Label alignment approximate; show pos + text when available (implemented).
priority: P0
acceptance_criteria: Companion can align route records to emitted tokens by id+pos without guessing the offset.
```

### ST-GAP-005 — Trace lifecycle events (authoritative run boundaries)

```yaml
id: ST-GAP-005
title: Generation lifecycle events in telemetry stream
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-tide/src/expert_map.rs (EventLog kinds cover residency only)
current_behavior: No "generation started/finished/cancelled" records; busy flag is a snapshot boolean.
limitation: Run boundaries are inferred from companion-side timing; cancelled vs. completed engine-side is indistinguishable.
companion_use_case: Precise recorded windows; verified cancellation status.
proposed_minimal_interface: Lifecycle event kinds (queued/started/finished/cancelled/error) with request id (ST-GAP-001) in the existing event log.
expected_data: kind + request_id + timestamps (and finish reason where known).
scientific_value: Measurement integrity for every recorded experiment.
performance_considerations: A few records per request.
privacy_considerations: No prompt content involved.
compatibility_considerations: New event_kinds entries; additive.
possible_workaround: Companion-side window + client-abort labelling (implemented).
priority: P0
acceptance_criteria: Recorder can state engine-verified start/end/cancel per run.
```

### ST-GAP-007 — Dropped/overwritten observation counters

```yaml
id: ST-GAP-007
title: Ring overwrite counters for routes/events
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-tide/src/expert_map.rs (RouteLog CAP 256, EventLog CAP 8192, pop_front on overflow)
current_behavior: Overflow silently discards oldest records; a lagging poller sees sequence jumps with no explicit loss signal.
limitation: Completeness of a trace cannot be proven from the payload alone.
companion_use_case: Observation-quality reporting (observed vs. partially observed).
proposed_minimal_interface: `routes_dropped` / `events_dropped` cumulative counters (or `oldest_available_seq`) in the snapshot.
expected_data: Two counters.
scientific_value: Converts guessed gaps into measured ones.
performance_considerations: Negligible.
privacy_considerations: None.
compatibility_considerations: Additive fields.
possible_workaround: Sequence-jump gap detection in the collector (implemented).
priority: P0
acceptance_criteria: Collector can distinguish "no loss" from "loss detected by sequence jump".
```

### ST-GAP-009 — Effective sampler configuration echo

```yaml
id: ST-GAP-009
title: Echo effective generation settings in responses
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/server.rs (ChatCompletionReq has no seed), qwen4_server.rs (seed/temp parsed), glm5_server.rs (temp/top_p only)
current_behavior: Responses do not echo which sampling parameters were applied; unsupported fields are silently ignored (e.g. seed on Inkling-2/GLM-5).
limitation: Reproducibility metadata must guess defaults from source profiles; "requested" can never be upgraded to "verified effective".
companion_use_case: Honest reproducibility records; correct dynamic controls without per-flavour source archaeology.
proposed_minimal_interface: Optional `effective_settings` object in chat responses (temperature, top_p, top_k, seed_used or null, thinking_temperature where applicable).
expected_data: Field-level effective values + seed actually used (never a secret).
scientific_value: Experiments become reproducible claims instead of source-based inferences.
performance_considerations: Negligible.
privacy_considerations: Seed echo is safe; no prompt data.
compatibility_considerations: Additive response field (OpenAI-extensible).
possible_workaround: Source-verified default profiles + provenance labels (implemented).
priority: P0
acceptance_criteria: Companion records verified effective settings when present, with provenance "server-acknowledged".
```

### ST-GAP-008 — Capability discovery endpoint

```yaml
id: ST-GAP-008
title: Machine-readable capability advertisement
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/{server,qwen4_server,glm5_server}.rs (per-flavour handlers differ)
current_behavior: Support matrix must be reverse-engineered from three server implementations (seed, top_k, expert-map, completions presence all differ).
limitation: Companion profile detection is heuristic (model id string / expert-map engine field).
companion_use_case: Correct dynamic UI controls for present *and future* flavours.
proposed_minimal_interface: `GET /v1/capabilities` (or extend /health) advertising engine flavour, params with ranges/defaults, telemetry schema version, feature flags.
expected_data: Structured capability map.
scientific_value: Prevents silently-wrong experiment settings on new flavours.
performance_considerations: Static per process.
privacy_considerations: None (no environment secrets).
compatibility_considerations: Additive endpoint; absence ⇒ current heuristic fallback.
possible_workaround: Source-verified profiles keyed by served-model id (implemented).
priority: P1
acceptance_criteria: Companion disables unsupported controls purely from discovery data.
```

### ST-GAP-006 — GLM-5 expert-map telemetry absence

```yaml
id: ST-GAP-006
title: Expert-map telemetry on the GLM-5 server flavour
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/glm5_server.rs (no /expert-map, /v1/expert-map, /v1/tide/stats routes found)
current_behavior: GLM-5 flavour exposes chat/models/health only.
limitation: Routing observability is unavailable for GLM-5 experiments; the companion panel must report unsupported.
companion_use_case: Parity of the observability workspace across flavours.
proposed_minimal_interface: Reuse the existing expert_map::json pipeline on the GLM lane(s) (the tide-side ExpertMap types are flavour-neutral).
expected_data: Same v3 schema.
scientific_value: Cross-model routing comparison.
performance_considerations: Host copies between steps, as on other flavours; watch overhead (their design already polls on demand).
privacy_considerations: Same token-text loopback rule applies.
compatibility_considerations: Additive routes on one flavour.
possible_workaround: Graceful "unsupported" labelling; chat/experiments still work (implemented).
priority: P1
acceptance_criteria: GLM-5 runs record routes with the same quality/correlation reporting.
```

### ST-GAP-003 — Generation-phase metadata on routes

```yaml
id: ST-GAP-003
title: Phase tags (prefill/decode/speculative/verify) on route records
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-tide/src/expert_map.rs (MapRoute: lane/pos/token only; doc: drafted rows not kept)
current_behavior: Routes do not say which phase/pass kind produced them; speculative intermediate rows are omitted.
limitation: Prefill vs. decode routing cannot be separated; speculative gaps look like missing data.
companion_use_case: Phase-aware routing analysis; honest "partially observed" reasons.
proposed_minimal_interface: Optional `phase` tag per route record.
expected_data: phase enum string.
scientific_value: Correct interpretation of routing statistics (prefill ≠ decode behaviour).
performance_considerations: Negligible.
privacy_considerations: None.
compatibility_considerations: Additive.
possible_workaround: Notes in correlation reporting (implemented).
priority: P1
acceptance_criteria: Analysis can split recorded routes by phase when present.
```

### ST-GAP-004 — Streaming telemetry (push instead of polling)

```yaml
id: ST-GAP-004
title: SSE subscription for expert-map updates with cursors
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/expert_map.rs (Ask: since/events_since polling contract)
current_behavior: Pull-only polling; completeness depends on poll cadence vs. the 256-route ring.
limitation: Fast generation can outrun any reasonable poll interval; polling itself may add load.
companion_use_case: Loss-free (or loss-accounted) recording without cadence tuning.
proposed_minimal_interface: `GET /v1/expert-map/stream?since=…` SSE emitting the same records, honouring the existing cursors.
expected_data: Same route/event records as frames.
scientific_value: Recorder fidelity independent of timing luck.
performance_considerations: One subscription per watcher; bounded buffers server-side still apply.
privacy_considerations: Same loopback token-text rule.
compatibility_considerations: Additive endpoint; polling remains supported.
possible_workaround: Configurable 250ms backend polling + gap detection (implemented).
priority: P1
acceptance_criteria: Recorder with streaming enabled reports zero unexplained gaps on workloads that gap under polling.
```

### ST-GAP-010 — Seed support parity (Inkling-2, GLM-5)

```yaml
id: ST-GAP-010
title: Honour client seed on Inkling-2 and GLM-5 flavours
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: server.rs (no seed field; seed = unix_secs ^ counter), glm5_server.rs (rng seeded created ^ req_id), qwen4_server.rs (seed honoured)
current_behavior: Only Qwen4 honours `seed`; determinism is still not guaranteed by seed alone (batching/speculation) — see baseline.
limitation: Repeated-sampling experiments cannot be seed-controlled on two of three flavours.
companion_use_case: Controlled variance studies (§12A/§13).
proposed_minimal_interface: Optional `seed` in the request structs, fed into the sampler RNG (echo via ST-GAP-009).
expected_data: seed_used echo when applied.
scientific_value: Reproducibility where the sampler allows it; honest labelling elsewhere.
performance_considerations: None.
privacy_considerations: None.
compatibility_considerations: Additive field; absent ⇒ current behaviour.
possible_workaround: UI marks seed unsupported per profile and never sends it (implemented).
priority: P1
acceptance_criteria: Same seed + same settings reproduce byte-identical greedy output on a quiet engine (where the engine can guarantee it), and the companion shows seed provenance.
```

### ST-GAP-011 — Optional next-token logprobs

```yaml
id: ST-GAP-011
title: Opt-in next-token logprobs in chat responses
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/*_server.rs (no logprobs fields in chunk/response construction)
current_behavior: No predictive-uncertainty signal is exposed.
limitation: Companion can only study outputs/routing, not per-token uncertainty trajectories.
companion_use_case: Uncertainty-aware divergence analysis (where did the trajectory become uncertain?).
proposed_minimal_interface: OpenAI-style `logprobs` opt-in per request (top candidates, bounded).
expected_data: token + top-k logprobs per emitted token.
scientific_value: High for divergence-point studies; belongs at the engine boundary because only the engine sees logits.
performance_considerations: Opt-in only; top-k bounded.
privacy_considerations: Logprobs can leak memorized text — keep opt-in + loopback defaults.
compatibility_considerations: Additive, opt-in.
possible_workaround: None (documented future capability).
priority: P2
acceptance_criteria: Recorded runs can store logprobs separately from text when requested.
```

### ST-GAP-012 — Optional router-logit observation

```yaml
id: ST-GAP-012
title: Opt-in router logits / full routing distribution
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-tide/src/expert_map.rs (picks carry top-k shares only)
current_behavior: Only truncated top-k shares are observable; full router distribution is not exposed.
limitation: Router entropy/uncertainty analysis is impossible; entropy reported by the companion is explicitly "observed top-k" entropy.
companion_use_case: Routing-uncertainty studies.
proposed_minimal_interface: Opt-in per-request/layer router-logit snapshots (bounded, sampled).
expected_data: logits or probabilities per expert for selected layers/tokens.
scientific_value: High, but data volume needs sampling design.
performance_considerations: Potentially large; must be opt-in + sampled + bounded.
privacy_considerations: Internal activations — loopback/opt-in only.
compatibility_considerations: Additive opt-in.
possible_workaround: Labelling top-k entropy honestly (implemented).
priority: P2
acceptance_criteria: Companion labels full-router vs. top-k entropy distinctly when data exists.
```

### ST-GAP-013 — Selected hidden-state extraction

```yaml
id: ST-GAP-013
title: Opt-in hidden-state/residual-stream snapshots
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: crates/smalltide-cli/src/qwen4_server.rs (dream_tap exists for Tsuki gates, not a general observation API)
current_behavior: No general hidden-state observation endpoint; the stock API is routing/residency only.
limitation: True latent-space inspection is impossible from the companion; routing-pattern space must not be mislabelled as model latent space.
companion_use_case: Future representation-level experimentation (§17).
proposed_minimal_interface: Opt-in, layer/token-selected snapshot endpoint with explicit shape/dtype metadata.
expected_data: tensors + position/layer/request correlation (needs ST-GAP-001/002).
scientific_value: Unlocks the next product level; engine-boundary by necessity (only the engine owns activations).
performance_considerations: Large; sampling/bounds essential.
privacy_considerations: Activations are sensitive; loopback/opt-in.
compatibility_considerations: Additive opt-in.
possible_workaround: Routing-pattern features + PCA labelled as observed-pattern space (planned M5; not faked).
priority: P2
acceptance_criteria: Companion can record a hidden-state snapshot tied to a run/token without claiming it today.
```

### ST-GAP-016 — Intervention hooks (future, P3)

```yaml
id: ST-GAP-016
title: Controlled activation/routing intervention hooks
status: observed
evidence:
  upstream_revision: f9173c8 (via local f36f4aa)
  source_location: (absence — no hook surface in stock API)
current_behavior: Variations are limited to inputs + supported generation settings.
limitation: No counterfactual internal interventions; causal claims about internals stay out of reach.
companion_use_case: §17 future workflow (observe → hypothesize → intervene → measure).
proposed_minimal_interface: Tiny, opt-in, auditable hook: named intervention points with recorded parameters, off by default.
expected_data: Intervention records replayable into runs (companion contract already reserves `interventions[]`).
scientific_value: The project's long-term core; must be designed with the engine owners, not bolted on.
performance_considerations: TBD by design.
privacy_considerations: Research-only, loopback, explicit enable.
compatibility_considerations: New opt-in surface; never required by the companion.
possible_workaround: None faked; documented future capability (implemented as documentation only).
priority: P3
acceptance_criteria: n/a this phase — design discussion item.
```

### Also noted (not separately numbered)

- **State checkpointing / counterfactual replay (ST-GAP-017, P3)** and
  **expert-output extraction (ST-GAP-014, P2)**, **attention observation
  (ST-GAP-015, P2)**: same posture as ST-GAP-013/016 — engine-boundary
  capabilities the companion must never fake. The run schema already reserves
  places (`interventions[]`, raw telemetry) so adoption later is additive.
- **Qwen4-only extras** (`decoded_tokens`, `prefill` in expert-map JSON) show
  flavours already diverge in payload extras — another argument for
  ST-GAP-008 discovery.
