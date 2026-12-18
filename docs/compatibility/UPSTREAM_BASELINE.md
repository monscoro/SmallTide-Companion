# Upstream Baseline — verified facts vs. assumptions

> Companion development baseline for the **unmodified** SmallTide server.
> Verified: 2026-12-18. Method: source inspection of a local checkout +
> GitHub API reads. **No live SmallTide server was reachable** during
> verification (probes to 127.0.0.1:8000/8080/11434/1234 timed out), so every
> runtime statement below is *source-verified, runtime not yet verified*
> unless explicitly marked otherwise. Nothing here is a fabricated live
> compatibility claim.

## Revisions

| Revision | Role |
|---|---|
| `f36f4aa04e594e594a3a639107fa37527399747c` | Local checkout actually read (`../SmallTide`, fork `monscoro/SmallTide`, branch `main`, clean tree). It is a merge of upstream main (v0.4.1) into the fork. |
| `f9173c853eb1bab9fc7a08751cce20fca47ffd98` | Upstream `raspy135/SmallTide#main` HEAD at verification time (`git ls-remote`, v0.4.1). Parent content of the local merge; server files were read in the local tree. Fork-only deltas vs. upstream were not exhaustively diffed — treat profile details as verified against this lineage, re-check on version bumps. |
| `d5f74ae70432998a8d512b20160a907b12793125` | Historical reference named in `Companion-Startup.md`. Ancestor of `f9173c8`; kept for provenance only. |

Upstream: https://github.com/raspy135/SmallTide — License: **MIT**
(`LICENSE`, "Copyright (c) 2026 Ryan Kojima"). Companion code is independent;
upstream is consumed over HTTP only.

## PR #15 assessment (rejected chat page)

- PR: `raspy135/SmallTide#15` "feat(server): built-in slim chat page at /chat",
  author `monscoro` (the companion repo owner), head `pr/chat-page` @
  `2a6cad37c71d342fb894a524f5756538273c9066` in fork `monscoro/SmallTide`,
  13 files, +3238/−2. State: **CLOSED, not merged** (closed 2026-12-16).
- Content: single-file `chat.html` served at `GET /chat` and `GET /` by all
  three server flavours, with localStorage history, attachments, opt-in
  browser web tools, sandboxed HTML preview.
- Reuse rights: upstream repo is MIT; PR author is the companion owner.
  Reuse *with* the MIT notice would have been lawful. **Decision (ADR-0002):
  no code copied.** The companion implements an independent, modular chat
  over the same public HTTP API. PR #15 is treated as design inspiration and
  API-usage reference only. This also preserves the architectural boundary
  that led to the PR's rejection: SmallTide stays an inference engine; the
  chat/workspace lives in the companion.

## HTTP surface (source-verified)

All three flavours serve `GET /health`, `GET /v1/models`, and
`POST /v1/chat/completions` (OpenAI-compatible). Served model ids:
`inkling-2-mini` (Inkling-2), `qwen4-35b-a3b` (Qwen4), `glm-5.3-flash` (GLM-5).

| Route | Inkling-2 (`server.rs`) | Qwen4 (`qwen4_server.rs`) | GLM-5 (`glm5_server.rs`) |
|---|---|---|---|
| `GET /health` | `{status, model}` | `{status, model, …}` | `{status, model, lanes, active}` |
| `GET /v1/models` | yes | yes | yes |
| `POST /v1/chat/completions` | yes (typed struct) | yes (manual JSON) | yes (manual JSON) |
| `POST /v1/completions` | yes | yes | **no** (404 catch-all) |
| `GET /expert-map` (page) | yes | yes | **no route found** |
| `GET /v1/expert-map` (JSON) | yes | yes (+ `decoded_tokens`, `prefill` extras) | **no route found** |
| `GET /v1/tide/stats` | yes | yes | **no route found** |
| `POST /v1/tide/config`, `/v1/overlay/reload`, `/v1/host/job`, `/v1/debug/prompt` | yes (mutations) | yes (mutations) | n/a |

The companion proxies only `GET /expert-map` and `GET /v1/expert-map`
(allowlist); it does not expose upstream mutations in the MVP.

### Streaming chat

- SSE `data: {…}\n\n` frames, OpenAI chunk shape:
  `choices[0].delta.content` for answer text,
  `choices[0].delta.reasoning_content` for emitted reasoning text,
  final chunk with `finish_reason` and `usage`, terminated by `data: [DONE]`.
- GLM-5 reasoning is split by its answer parser into the same fields.
- Non-streaming JSON responses exist on all flavours (`message.content`,
  `message.reasoning_content` where applicable).

### Sampling parameters (per-request)

| Parameter | Inkling-2 | Qwen4 | GLM-5 |
|---|---|---|---|
| `temperature` | yes, default 0.6 | yes, validated [0.0, 2.0], default `SMALLTIDE_TEMPERATURE` or 0.6 | yes, default 0.6 |
| `thinking_temperature` | yes; default env/variant-dependent (0.9 stock, 1.1 `*-noloop*`) | yes; default = temperature, else env or 0.93 | **not read** |
| `top_p` | yes, default 0.95 | yes, default 0.95 | yes, default 0.95 |
| `top_k` | yes; absent→40, 0→unlimited | yes; absent→20 | **not read** |
| `seed` | **no field** — sampler seed is `unix_secs ^ counter`; unknown fields silently ignored by Serde | yes (`u64`); absent→time-derived | **not read** — RNG seeded `created ^ req_id` |
| `max_tokens` / `max_completion_tokens` | yes; env default (`SMALLTIDE_MAX_TOKENS`, 128K fallback) | yes; env default 131072 | yes; env default 49152 |
| `repetition_penalty` | yes | yes | not read |
| `cache_prompt` | yes | yes | yes (default true) |
| `stop` | yes | yes | not obviously read (unknown) |
| `reasoning_budget` | shared struct has thinking-temp only | yes (`reasoning_budget`/`thinking_budget`, also in `chat_template_kwargs`) | via `reasoning_effort` instead |

Consequences encoded in the companion: unsupported fields are **not sent**
for the detected profile, and settings are labelled requested / server-default
(source-verified) / unknown — never "acknowledged", because no upstream
response echoes effective sampling settings.

### Expert-map telemetry (`GET /v1/expert-map`, JSON `version: 3`)

Source: `crates/smalltide-cli/src/expert_map.rs` (`json`, `Ask::parse`) and
`crates/smalltide-tide/src/expert_map.rs` (bounded rings). Servers:
`server.rs` (engine `inkling2`) and `qwen4_server.rs` (engine `qwen4`).

- Query (incremental poll): `since` (route cursor), `events_since`,
  `demand=0/1`, `routes=0`, `compact=1`, `states_hash=<hex>`.
- Top-level: `boot` (ms epoch of first answer; changes on restart),
  `model`, `engine`, `layers`, `experts_per_layer`, `physical_layers`,
  `total_experts`, `counts`, `resident_per_layer`, `states`, `states_hash`,
  `has_demand`, `demand`, `events`, `event_seq`, `event_kinds`, `routes`,
  `route_seq`, `tokens_shown`, `busy`, `stale`, `sampled_at`, `rescue`.
  Qwen4 adds `decoded_tokens` and `prefill`.
- `states`: per-row digit strings — `0` not_loaded, `1` resident, `2` hot,
  `3` loading; `null` when `states_hash` matches (unchanged).
- `demand`: per-row base-36 strings (0 = none … z = row maximum); `null`
  when `demand=0` or the engine keeps none.
- `routes[]` (oldest first): `{seq, age_ms, lane, pos, token, k, experts[],
  share[], missed}` — `experts/share/missed` are flat `[row*k + pick]`;
  `share` in thousandths (top-k routing weights); `missed` is a `0`/`1`
  digit string (pick not resident and not rescued → skipped in that pass).
  With `compact=1` and `experts ≤ 256`, `p` replaces the arrays: base64 of
  2 bytes/pick `[expert_u8, (missed<<7) | share_0_127]`.
- `token`: **decoded token text** (string) or `null`. The token *id* is not
  exposed in JSON. Text is only sent to loopback peers (Inkling-2 server
  explicitly; the cached snapshot copy additionally nulls it). Proxied
  through a loopback-bound companion, upstream therefore sees a loopback
  peer — one more reason the companion must not be casually LAN-exposed.
- `events[]`: `[seq, age_ms, layerRow, expert, kind, sharePerMille,
  victimRow, victimExpert]`; kinds: 1 hot read, 2 inline rescue,
  3 adaptation, 4 preload, 5 predicted read, 6 rescue not kept.
- **Bounded rings**: routes CAP = **256**, events CAP = **8192**
  (`RouteLog`/`EventLog`). A poller that lags loses routes permanently and
  silently — hence companion-side gap detection by sequence jump.
- Semantics that constrain interpretation (upstream doc comments):
  a route records the token **fed into** that pass (`pos`, lane); that token
  predicts/outputs the *following* token, so route↔emitted-text alignment is
  offset by construction. Speculative/batched passes may omit intermediate
  routing. Routes are global engine observations with **no request id**.

### Cancellation, auth, CORS, locality

- Cancellation: Inkling-2 server documents client-disconnect abort
  (`server.rs` request handling comments). Qwen4/GLM-5 write-failure paths
  return from handlers; engine-side effect is **not runtime-verified**.
  The companion propagates browser aborts and labels them *client-abort*,
  never engine-verified cancellation.
- Auth: the surveyed servers perform no API-key check themselves.
  The stock expert-map page optionally sends `Authorization: Bearer …`
  from a `smalltide-key` sessionStorage entry. The companion accepts an
  optional server-side `STC_UPSTREAM_API_KEY` and forwards it upstream;
  it is never sent to the browser or logged.
- CORS: upstream sends `Access-Control-Allow-Origin: *` on JSON/SSE/HTML
  responses. The companion still serves same-origin and guards its own
  mutating API (Host/Origin checks) — upstream permissiveness is not
  inherited as a design assumption.
- Locality: stock servers default-bind `127.0.0.1` (`SMALLTIDE_HOST`).
  A reverse proxy changes the peer address upstream sees; see the
  token-text note above.

## Live verification addendum — Qwen4 @ 127.0.0.1:7606 (2026-12-18)

A stock Qwen4-35B-A3B server became available locally; the items above were
re-checked at runtime through direct probes and through the companion
(recorded experiment "live-verification qwen4 :7606"). Runtime-confirmed
deltas/refinements vs. the source-only baseline:

- `/health` shape is exactly `{"status":"ok","model":"qwen4-35b-a3b"}`.
  `/v1/models` entries carry `context_length`/`max_model_len` (262144) and
  **no** `owned_by` on this flavour.
- Expert-map: `version 3`, `engine "qwen4"`, 40 layers × 256 experts,
  route `k=8`; `compact=1` works at exactly 256 experts/layer;
  `states_hash` elision works; `decoded_tokens` present from boot,
  `prefill` appears after prefill activity; `tokens_shown=true` and route
  `token` values are strings for this loopback client; demand populated.
- Terminal SSE events are **split**: a finish chunk (`finish_reason`),
  a separate usage chunk, then `data: [DONE]`. Parsers/recorders must merge
  them (null-later must not overwrite real-later-earlier values) — this
  caught a real companion bug, fixed with a regression test.
- `temperature: 3.0` → HTTP 400 with `invalid_request_error` (loud).
- Reasoning-first behaviour: short budgets can be consumed entirely by
  emitted reasoning (`finish_reason=length`, zero answer content).
- Client disconnect mid-stream: `route_seq` plateaus and `busy` clears
  within ~1 s — consistent with engine abort (one indirect observation).
- Same prompt + `seed=42` still yielded different outputs across runs
  (311 vs. 730 completion tokens): seed acceptance ≠ determinism. Within a
  long-lived serving process, session/prefix-cache state is an additional
  unobservable variable between requests — recorded runs can freeze only
  the client-side input and settings, never the server's internal state.
- Collector at 250 ms over short generations: quality `observed`, zero
  sequence gaps; collected routes (131–263) are fewer than emitted tokens
  because speculative intermediate rows are omitted upstream.

- Tool calling: streamed `delta.tool_calls` fragments (index/id/function)
  confirmed live; a full search→fetch→answer loop through the companion's
  opt-in `--webtools` completed against this server.
- One guard bug was caught live: the companion's SSRF check initially
  rejected legitimate IPv6 global-unicast answers (first-hextet regex);
  fixed + regression-tested (GitHub Pages / Fastly ranges).

Still **not** runtime-verified: Inkling-2 and GLM-5 flavours, non-loopback
token-text behaviour, ring-overflow gap rates under long/fast generation,
and any polling-overhead number.

## Assumptions NOT made

- That a live server accepts/echoes any given parameter (possible silent
  ignores are documented per flavour above).
- That telemetry can be attributed to a specific companion run exactly
  (window-only correlation, possible contamination by other clients).
- That GLM-5 lacks expert-map support forever — only that no such route
  exists in the inspected source (see ST-GAP-006).
- Any claim about hidden states, router logits, expert contributions, or
  causal effects: the stock API exposes none of them.
