# Capability Matrix

States: `supported` · `unsupported` · `unknown` (with scope where relevant).
Evidence levels: **S** = source-verified (upstream lineage `f9173c8`, read
2026-12-18 via local checkout `f36f4aa`), **R** = runtime-verified against a
live server, **M** = mock-tested only. Initially nothing was R (no server
reachable during baseline verification); on 2026-12-18 a stock Qwen4 server
became available and the Qwen4 column gained R evidence (see below).
Mock coverage is real (unit/integration/smoke) but proves the companion
against a simulated upstream, not against SmallTide itself.

This matrix is the human-readable twin of `src/adapters/capabilities.ts`;
keep both in sync when profiles change.

**Live update 2026-12-18:** a stock Qwen4 server (`qwen4-35b-a3b`) was
verified live on `127.0.0.1:7606` through the companion (see "Live
verification" below). Qwen4 rows marked **R** are runtime-verified there;
Inkling-2 and GLM-5 remain source-verified only.

| Capability | Inkling-2 | Qwen4 | GLM-5 | Mock | Evidence |
|---|---|---|---|---|---|
| `health` (GET /health) | supported | supported | supported | supported | S; Qwen4 R (shape `{status, model}` only) |
| `models.list` (GET /v1/models) | supported | supported | supported | supported | S; Qwen4 R (entry carries `context_length`/`max_model_len`, no `owned_by`) |
| `chat.streaming` (SSE) | supported | supported | supported | supported | S; Qwen4 R; M (integration) |
| `chat.nonstreaming` | supported | supported | supported | supported | S |
| `tools` (function calling) | supported | supported | supported | supported (never emits calls) | S; Qwen4 R (delta.tool_calls streaming + full loop live-verified 2026-12-18); companion sends tools only with --webtools + UI toggle |
| `completions` (/v1/completions) | supported | supported | unsupported | supported | S |
| `expertMap.page` (GET /expert-map) | supported, read-only | supported, read-only | unsupported | supported (simulated page) | S |
| `expertMap.json` (GET /v1/expert-map v3) | supported, read-only | supported, read-only | unsupported | supported (simulated v3) | S; Qwen4 R (v3, 40×256, compact `p`, `states_hash` elision all confirmed); M |
| `expertMap.tokenText` | supported¹ | supported¹ | unsupported | supported (simulated) | S; Qwen4 R (loopback: `tokens_shown=true`, sampled route tokens all strings) |
| `runtime.stats` (GET /v1/tide/stats) | supported, read-only | supported, read-only | unsupported | supported (simulated) | S |
| `param.temperature` | supported, per-request (default 0.6) | supported, per-request ([0,2] validated) | supported, per-request (0.6) | supported | S; Qwen4 R (3.0 → HTTP 400 loud failure) |
| `param.thinkingTemperature` | supported, per-request (default variant/env-dependent) | supported, per-request (default 0.93 lineage) | unsupported | supported | S |
| `param.topP` | supported (0.95) | supported (0.95) | supported (0.95) | supported | S |
| `param.topK` | supported (absent→40, 0→∞) | supported (absent→20) | unsupported | supported | S |
| `param.seed` | **unsupported** (no field; silently ignored) | supported (u64) | **unsupported** (internal seeding) | supported (deterministic sim) | S; Qwen4 accepted live, but identical seed+prompt still produced different outputs across runs — no determinism guarantee observed |
| `param.maxTokens` | supported | supported | supported | supported | S (different env defaults) |
| `param.repetitionPenalty` | supported | supported | unsupported | supported | S |
| `param.cachePrompt` | supported | supported | supported | supported | S |
| `param.stop` | supported | supported | unknown | supported | S (GLM: not observed) |
| `param.reasoningBudget` | unsupported² | supported | via `reasoning_effort` (not exposed by companion MVP) | — | S |
| `request.cancellation` | supported (disconnect abort documented) | supported (observed once: client abort → `route_seq` plateau + `busy=false`) | unknown | supported (AbortSignal) | S; Qwen4 R (indirect, single observation) |
| `telemetry.requestId` | unsupported | unsupported | unsupported | unsupported³ | S |
| `runtime.effectiveSettingsAck` | unsupported | unsupported | unsupported | unsupported³ | S (no echo in responses) |

¹ Token text in routes is exposed only to loopback peers upstream.
² Inkling-2 has `thinking_temperature` but no reasoning-budget knob in the
inspected handler.
³ By design the mock mirrors the real limitation so tests exercise the same
honest-degradation paths.

## Live verification — Qwen4 @ 127.0.0.1:7606 (2026-12-18)

Method: direct probes + companion recorded experiment
("live-verification qwen4 :7606", 4 runs stored in `data/`). Findings:

- `/health` → `{"status":"ok","model":"qwen4-35b-a3b"}` (minimal shape);
  `/v1/models` entry adds `context_length`/`max_model_len` (262144), no
  `owned_by`. Companion profile detection → `qwen4` ✔.
- Expert-map v3 confirmed live: 40 layers × 256 experts/layer, `k=8` picks
  per route (picks array = 40×8), `compact=1` returns base64 `p`,
  `states_hash` elides `states` to null, `decoded_tokens` present,
  `prefill` key appears after prefill activity, `tokens_shown=true` and
  sampled route tokens are strings (loopback client). Demand populated
  (`has_demand=true`).
- SSE: `reasoning_content` precedes content (this prompt spent entire
  256-token budgets inside reasoning, `finish_reason=length`); with enough
  budget, real answer content + `stop` follow. **Terminal events are split**
  across chunks (finish chunk, usage chunk, `[DONE]`) — a real recorder bug
  (null-overwrite) was found by this and fixed with a regression test.
- Temperature 3.0 → HTTP 400 `invalid_request_error` (loud validation) ✔.
- Client abort mid-stream (2 s into a 4096-token stream): `route_seq`
  stopped advancing and `busy` returned false — consistent with engine-side
  abort on disconnect (single indirect observation).
- Collector live: recorded runs reached quality `observed`, 131–263 routes,
  0 gaps at 250 ms polling for these short generations; raw snapshots kept.
  (Route count < emitted tokens: speculative rows are omitted upstream, as
  documented — not a collector loss by itself.)
- Seed honesty check: same prompt + `seed=42` produced materially different
  outputs/lengths across runs (311 vs. 730 completion tokens). Seed is
  accepted; determinism is **not** observed. The companion must never claim
  deterministic reproduction from seed alone (already its stated rule).
- Polling overhead: **not measured** (single-run wall times only; no
  controlled A/B yet) — remains on the backlog below.

## Verification backlog (remaining S → R)

1. ✅ Qwen4: health/models/capabilities equivalence, streaming, expert-map
   (compact/hash/token visibility), loud temperature validation, abort —
   done 2026-12-18 (above).
2. ⏳ Inkling-2 + GLM-5 live passes (same checklist; GLM-5 404 confirmations
   for `/expert-map`, `/v1/expert-map`, `/v1/tide/stats`, `/v1/completions`).
3. ⏳ Silent-ignore probes that can fail loudly (Inkling-2 `seed` acceptance
   with no effect; GLM-5 `top_k`).
4. ⏳ Ring behaviour under fast/long generation (gap rate vs. poll cadence).
5. ⏳ Controlled polling-overhead measurement (watched vs. unwatched tok/s,
   repeated, same prompt/settings).

Until a flavour is live-verified the UI labels its profile as
source-verified and live state as detected-at-runtime (model id /
expert-map engine string), which is exactly what the code does — see
`docs/DEVELOPMENT_STATUS.md`.
