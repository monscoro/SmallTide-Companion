# Capability Matrix

States: `supported` · `unsupported` · `unknown` (with scope where relevant).
Evidence levels: **S** = source-verified (upstream lineage `f9173c8`, read
2026-12-18 via local checkout `f36f4aa`), **R** = runtime-verified against a
live server, **M** = mock-tested only. As of the initial release **nothing is
R** for a real SmallTide server — no server was reachable during baseline
verification. Mock coverage is real (unit/integration/smoke) but proves the
companion against a simulated upstream, not against SmallTide itself.

This matrix is the human-readable twin of `src/adapters/capabilities.ts`;
keep both in sync when profiles change.

| Capability | Inkling-2 | Qwen4 | GLM-5 | Mock | Evidence |
|---|---|---|---|---|---|
| `health` (GET /health) | supported | supported | supported | supported | S (shapes differ slightly) |
| `models.list` (GET /v1/models) | supported | supported | supported | supported | S |
| `chat.streaming` (SSE) | supported | supported | supported | supported | S; M (integration) |
| `chat.nonstreaming` | supported | supported | supported | supported | S |
| `completions` (/v1/completions) | supported | supported | unsupported | supported | S |
| `expertMap.page` (GET /expert-map) | supported, read-only | supported, read-only | unsupported | supported (simulated page) | S |
| `expertMap.json` (GET /v1/expert-map v3) | supported, read-only | supported, read-only | unsupported | supported (simulated v3) | S; M |
| `expertMap.tokenText` | supported¹ | supported¹ | unsupported | supported (simulated) | S |
| `runtime.stats` (GET /v1/tide/stats) | supported, read-only | supported, read-only | unsupported | supported (simulated) | S |
| `param.temperature` | supported, per-request (default 0.6) | supported, per-request ([0,2] validated) | supported, per-request (0.6) | supported | S |
| `param.thinkingTemperature` | supported, per-request (default variant/env-dependent) | supported, per-request (default 0.93 lineage) | unsupported | supported | S |
| `param.topP` | supported (0.95) | supported (0.95) | supported (0.95) | supported | S |
| `param.topK` | supported (absent→40, 0→∞) | supported (absent→20) | unsupported | supported | S |
| `param.seed` | **unsupported** (no field; silently ignored) | supported (u64) | **unsupported** (internal seeding) | supported (deterministic sim) | S |
| `param.maxTokens` | supported | supported | supported | supported | S (different env defaults) |
| `param.repetitionPenalty` | supported | supported | unsupported | supported | S |
| `param.cachePrompt` | supported | supported | supported | supported | S |
| `param.stop` | supported | supported | unknown | supported | S (GLM: not observed) |
| `param.reasoningBudget` | unsupported² | supported | via `reasoning_effort` (not exposed by companion MVP) | — | S |
| `request.cancellation` | supported (disconnect abort documented) | unknown | unknown | supported (AbortSignal) | S |
| `telemetry.requestId` | unsupported | unsupported | unsupported | unsupported³ | S |
| `runtime.effectiveSettingsAck` | unsupported | unsupported | unsupported | unsupported³ | S (no echo in responses) |

¹ Token text in routes is exposed only to loopback peers upstream.
² Inkling-2 has `thinking_temperature` but no reasoning-budget knob in the
inspected handler.
³ By design the mock mirrors the real limitation so tests exercise the same
honest-degradation paths.

## Verification backlog (what would raise S → R)

1. Boot each flavour stock server; hit `/health`, `/v1/models`,
   `/api/capabilities` equivalence through the companion.
2. Stream one chat completion per flavour; confirm delta fields, `[DONE]`,
   usage, and cancellation behaviour (disconnect mid-stream).
3. Poll `/v1/expert-map` during generation on Inkling-2/Qwen4: schema
   version, compact mode, `states_hash` elision, token visibility from
   loopback vs. non-loopback, ring behaviour under fast generation.
4. Parameter probes that can *fail loudly* upstream (e.g. Qwen4 temperature
   out of range → 400) vs. silent-ignore cases (Inkling-2 `seed`).
5. Confirm GLM-5 404 behaviour for `/expert-map`, `/v1/expert-map`,
   `/v1/tide/stats`, `/v1/completions`.
6. Measure whether companion telemetry polling (default 250 ms) measurably
   affects tokens/sec on a watched vs. unwatched engine.

Until then the UI labels profiles as source-verified and live state as
detected-at-runtime (model id / expert-map engine string), which is exactly
what the code does — see `docs/DEVELOPMENT_STATUS.md`.
