# Capability Requests — prioritized summary

Condensed index of `UPSTREAM_GAPS.md`. **Nothing here has been filed
upstream**; creating issues/PRs against SmallTide requires explicit user
authorization (Startup §3.1). Priorities: P0 correctness/reliable
observation · P1 observability · P2 representation analysis ·
P3 controlled intervention.

| Priority | ID | Request (one line) | Why it belongs at the engine boundary |
|---|---|---|---|
| P0 | ST-GAP-001 | Request id on telemetry routes/events | Only the engine knows which request a pass belongs to. |
| P0 | ST-GAP-002 | Token id + phase semantics on routes | Only the engine knows fed-in token id and pass phase. |
| P0 | ST-GAP-005 | Lifecycle events (start/finish/cancel) | Authoritative boundaries exist only engine-side. |
| P0 | ST-GAP-007 | Ring overwrite counters | The ring owner alone can count losses exactly. |
| P0 | ST-GAP-009 | Effective-settings echo | Only the engine knows what it applied (vs. silently ignored). |
| P1 | ST-GAP-008 | Capability discovery endpoint | Flavours already diverge; advertisement must come from the serving process. |
| P1 | ST-GAP-006 | GLM-5 expert-map telemetry | Routing data originates in the GLM lanes. |
| P1 | ST-GAP-003 | Phase tags on routes | The scheduler knows prefill/decode/speculative context. |
| P1 | ST-GAP-004 | Streaming telemetry subscription | Push must originate where records are produced. |
| P1 | ST-GAP-010 | Seed parity (Inkling-2/GLM-5) | Sampler RNG seeding is engine-internal. |
| P2 | ST-GAP-011 | Opt-in next-token logprobs | Logits exist only inside the engine step. |
| P2 | ST-GAP-012 | Opt-in router logits | Router outputs are engine-internal activations. |
| P2 | ST-GAP-013 | Selected hidden-state snapshots | Activations never leave the process today. |
| P2 | ST-GAP-014/015 | Expert-output / attention observation | Same boundary argument as 013. |
| P3 | ST-GAP-016 | Intervention hooks | Mutating internals is inherently an engine feature. |
| P3 | ST-GAP-017 | Checkpointing / counterfactual replay | KV/state ownership is engine-side. |

Design principles for any future proposal (Startup §18): minimal, opt-in,
engine-neutral interfaces; additive JSON/endpoint changes; loopback-safe
defaults (especially token text and anything activation-shaped); no prompt
content in ids/counters; bounded data volumes with sampling where tensors
are involved.
