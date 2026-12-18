# SmallTide Companion

An experimentation & observability workspace for an **unmodified**
[SmallTide](https://github.com/raspy135/SmallTide) inference server.

> How can we make an LLM's observable internal behaviour understandable,
> explorable, and experimentally useful while interacting with it?

The chat interface is the interaction surface. The expert map is an
observation surface. The experiment controller is the operational core.
The recorded experiment is the primary data object.

The companion is a separate local web app (default `http://127.0.0.1:8080`)
next to your SmallTide server (default `http://127.0.0.1:8000`). It adds
value by **composition over the stock HTTP/SSE/JSON API** — it never
patches, forks, or instruments SmallTide.

![status](https://img.shields.io/badge/status-v0.1.0%20(M0–M3%20MVP)-blue)

## What it does today (v0.1.0, milestones M0–M3)

- **Streaming chat** with reasoning view, stop button (abort propagates
  upstream, labelled client-abort), and capability-gated generation
  controls (temperature, thinking temperature, top-p, top-k, seed,
  reasoning budget, max tokens, repetition penalty, cache-prompt, stop
  sequences). Unsupported parameters per engine flavour are disabled and
  never sent — e.g. `seed` is only offered for Qwen4, because
  Inkling-2/GLM-5 ignore it.
- **Optional web research tools** (off by default, `--webtools`): the model
  can call `web_search`, `web_fetch` and `research_request`
  (Wikipedia/arXiv/HackerNews) from the chat; the companion executes them
  server-side with SSRF guards and feeds results back into the loop.
  See “Web research tools” below.
- **Connection & capability discovery**: health, served model, engine
  profile (inkling2/qwen4/glm5/mock), and a transparent capability table
  (supported / unsupported / unknown, with evidence notes).
- **Expert map, two ways**: the companion's own canvas (residency +
  observed routing frequency, layer/expert selection) fed by a **backend
  telemetry recorder** that polls independently of the browser tab — plus
  the stock upstream expert-map page proxied unchanged in an iframe.
- **Recorded experiments**: freeze a prompt + settings, then run baseline /
  repeats / parameter sweeps (visual min/max/step builder with live
  preview) / prompt variants, with prominent job progress + stop.
  **Settings presets** exist
  in two scopes — *Generation* (also as a bar in the Generation controls)
  and *Experiments* (sidebar tabs in this panel; applied experiment presets
  become the freeze/job baseline, independent of later control tweaks).
  Built-ins are read-only; modified copies save under your own name. Both
  preset areas and the Capabilities panel are collapsible. Every run persists exact
  input, requested vs. effective settings (with provenance), streamed
  output, timings, and raw + normalized routing telemetry with explicit
  observation quality and correlation labelling (`window-only` — upstream
  routes carry no request id, so exact attribution is never claimed).
- **Comparison & replay**: edit-similarity / token-Jaccard / bigram /
  first-divergence text metrics, routing-overlap and observed-entropy
  analysis, replay of recordings (never triggers inference), JSON export
  of whole experiments.

Honesty rules are built in: missing ≠ zero, unknown ≠ negative, routing
share ≠ semantic contribution, correlation ≠ causation. See
[`docs/architecture/SYSTEM_OVERVIEW.md`](docs/architecture/SYSTEM_OVERVIEW.md)
and [`docs/compatibility/UPSTREAM_BASELINE.md`](docs/compatibility/UPSTREAM_BASELINE.md).

## Quick start

Requirements: Node ≥ 20. For real inference you also need a stock SmallTide
server running (any flavour); for a first look, mock mode needs neither
GPU nor model weights.

```bash
npm install
npm run build

# Option A: simulated engine (clearly labelled SIMULATED everywhere)
npm start -- --mock

# Option B: against your unmodified SmallTide server
npm start                                    # upstream http://127.0.0.1:8000
npm start -- --upstream http://127.0.0.1:8000 --port 8080
```

Open <http://127.0.0.1:8080>, check the connection indicator (top right),
chat, then *Freeze current chat as experiment* to start recording runs.

### Configuration

| Setting | Env / flag | Default |
|---|---|---|
| Companion port | `--port` / `STC_PORT` | `8080` |
| Bind host | `--host` / `STC_HOST` | `127.0.0.1` (loopback only) |
| SmallTide address | `--upstream` / `STC_UPSTREAM_URL` | `http://127.0.0.1:8000` |
| Mock mode | `--mock` / `SMALLTIDE_COMPANION_MOCK=1` | off |
| Data directory | `--data` / `STC_DATA_DIR` | `./data` |
| Telemetry poll cadence | `STC_POLL_MS` | `250` |
| Upstream API key (server-side only) | `STC_UPSTREAM_API_KEY` | unset |

The upstream URL can also be changed from the UI (validated, loopback-guarded).
Recordings live in `data/store.json` (gitignored) — prompts and telemetry are
sensitive local data: export via the UI, delete via UI or by removing `data/`.

## Compatibility (read this before trusting a flavour claim)

Capability profiles are **source-verified** against upstream `f9173c8`
(v0.4.1 lineage, inspected 2026-12-18). The Qwen4 flavour was additionally
**live-verified** on 2026-12-18 (expert-map v3 incl. compact routes, SSE
flow incl. split terminal chunks, loud parameter validation, abort
behaviour); Inkling-2/GLM-5 remain source-verified only — the app says so
in the Capabilities panel. Headlines:

- Expert-map telemetry exists on Inkling-2/Qwen4; **GLM-5 has none** in the
  inspected source (panel reports `unsupported`, chat still works).
- `seed` works only on Qwen4. Inkling-2/GLM-5 silently ignore it upstream.
- Telemetry routes have no request id → run correlation is window-only.
- The upstream route ring holds 256 routes: fast generation can outrun any
  poller; the recorder detects sequence gaps and reports partial quality.

Full matrix: [`docs/compatibility/CAPABILITY_MATRIX.md`](docs/compatibility/CAPABILITY_MATRIX.md) ·
upstream gaps & proposals: [`docs/upstream/UPSTREAM_GAPS.md`](docs/upstream/UPSTREAM_GAPS.md)

## Web research tools (opt-in)

```bash
npm start -- --webtools        # or STC_WEB_TOOLS=1
```

With the flag set, the chat panel shows a “web research tools” toggle
plus per-tool switches (`web_search` and `web_fetch` on by default,
`research_request` — Wikipedia/arXiv/HackerNews — off by default since
search+fetch usually suffice; hover any tool name for its help text).
When on, the companion offers the *selected* tools to the model,
executes calls server-side, and loops results back until the model
answers (tool activity is shown in the chat). The Generation controls
live at the top of the Experiments panel (they double as experiment
baselines; the chat links down to them). Live-verified against Qwen4
tool-calling.

Guardrails: disabled by default; http(s) public URLs only (private,
loopback, link-local and mixed-resolution hosts refused; redirects not
followed); timeouts and size caps bound every fetch. Tool results are
**live external data**: exchanges using tools are deliberately *not*
recorded into experiments (they could not be frozen/replayed honestly) —
the UI says so when you try. Search-result parsing is best-effort against
third-party markup/APIs and may degrade if they change.

## Development

```bash
npm run typecheck   # server + UI TypeScript
npm test            # unit + integration (mock upstream over HTTP; no GPU)
npm run smoke       # boots --mock and walks UI/API/record/repeat/export flows
npm run dev:ui      # Vite dev server :5173 → proxies /api to :8080
```

Architecture (contracts → adapters → telemetry/experiments → server → UI)
is documented in [`docs/architecture/SYSTEM_OVERVIEW.md`](docs/architecture/SYSTEM_OVERVIEW.md).
Decisions: [`docs/decisions/`](docs/decisions/). Working rules for agents:
[`AGENTS.md`](AGENTS.md). Status & roadmap: [`docs/DEVELOPMENT_STATUS.md`](docs/DEVELOPMENT_STATUS.md),
[`docs/ROADMAP.md`](docs/ROADMAP.md). Chronological log:
[`Implementations-Milestones.md`](Implementations-Milestones.md).

## Security posture

Local research tool: loopback bind (non-loopback refused unless
`STC_ALLOW_NONLOOPBACK=1`), same-origin UI/API, explicit proxy allowlist
(only the two expert-map GETs; upstream mutations are never proxied),
Host/Origin guards on mutating calls, upstream URL validation (no embedded
credentials, no cloud-metadata hosts), optional upstream API key kept
server-side and never logged. Note: proxied through this loopback companion,
upstream sees a loopback peer (relevant for its token-text exposure rule) —
another reason not to expose the companion casually. Model output is always
rendered as text, never as executable HTML.

## License

MIT — see [`LICENSE`](LICENSE). SmallTide itself is MIT-licensed by its
authors (https://github.com/raspy135/SmallTide); this companion is an
independent project that consumes SmallTide's public HTTP API. The rejected
upstream PR #15 (chat page by this repo's maintainer) inspired this project;
no code was copied (see `docs/decisions/ADR-0002-pr15-reuse.md`).

## Roadmap

M0–M3 (investigation, working companion, recorded experiments, controlled
variance) shipped as v0.1.0. Next: M4 interactive expert map (run timelines,
shared selection across panels), M5 routing-pattern analysis (feature vectors,
PCA *Routing Pattern Space*, routing-oriented prompt exploration), M6 release
hardening. Details in [`docs/ROADMAP.md`](docs/ROADMAP.md).
