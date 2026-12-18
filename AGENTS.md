# AGENTS.md — working rules for coding agents in this repo

## Product purpose

SmallTide Companion is an independent experimentation & observability
workspace for an **unmodified** SmallTide inference server: chat as the
interaction surface, expert map as observation surface, experiment
controller as operational core, recorded experiment as primary data object.
Central question: *how can an LLM's observable internal behaviour be made
understandable, explorable, and experimentally useful while interacting
with it?* Full brief: `Companion-Startup.md` (repo root, UTF-16 — read via
a UTF-8 copy; do not edit/commit it without asking the user).

## Non-negotiable constraints

1. **Never modify SmallTide.** No fork, branch, patch, binary change,
   injection, custom host executable, or dependence on a modified checkout.
   Upstream may be *read* (locally at `../SmallTide`) but never written.
   All work happens in this repo.
2. **No push/publish/upstream issues without explicit user authorization.**
   Local commits are fine; report them.
3. **Observe limitations, don't circumvent them.** Missing API ⇒ document
   it (`docs/upstream/UPSTREAM_GAPS.md`, template in Startup §18), degrade
   gracefully, continue. Never fake a capability (no invented hidden
   states, interventions, or "acknowledged" settings).
4. **Composition over coupling.** UI panels communicate via shared
   selection state + typed events (`src/contracts/events.ts`), never by
   manipulating each other's DOM. Engine specifics live only in adapters.
5. **Local-first security.** Loopback bind by default, explicit proxy
   allowlist (`/expert-map`, `/v1/expert-map` GETs only), validated upstream
   URL, Host/Origin guards on mutations, secrets server-side only and never
   logged. Model output is never rendered as trusted HTML.

## Scientific correctness rules (binding)

- Distinguish observed / derived / hypothesized / not-observable /
  requires-future-API in UI text and docs.
- A missing value is not a zero; unknown is not negative.
- Routing share ≠ semantic contribution. Activated expert ≠ responsible
  for a concept. Routing-pattern projection ≠ model latent space.
  Temperature ≠ "creativity state". Association ≠ causation; later routing
  differences may be *effects* of earlier output divergence.
- Run↔telemetry correlation is **window-only** (no upstream request id):
  always state correlation quality; never present exact token alignment.
  A route's token is the text fed *into* that pass (predicts the next token).
- Emitted reasoning text ≠ hidden activations / faithful compute record.
- Keep requested / acknowledged / verified-effective / unknown settings
  distinct. A 200 response proves nothing about a parameter taking effect.

## Repository conventions

- TypeScript everywhere; backend has **zero runtime dependencies**
  (devDeps only). Frontend is vanilla TS modules built by Vite.
- Layout: `src/contracts` (types) · `src/adapters` (engine boundary) ·
  `src/telemetry` · `src/experiments` · `src/analysis` · `src/server` ·
  `src/ui`; tests in `tests/{unit,integration}`; docs in `docs/`.
- Server-side imports use `.js` extensions (NodeNext); UI imports are
  extensionless (bundler). Don't mix.
- Durable context lives in-repo: `SCRATCHPAD.md` (working plan),
  `Implementations-Milestones.md` (chronological log),
  `docs/DEVELOPMENT_STATUS.md` (current status), `docs/ROADMAP.md`,
  `docs/decisions/` (ADRs), `docs/compatibility/`, `docs/upstream/`.
  Update them as part of every milestone — not from memory later.

## Development commands

```bash
npm install
npm run build        # tsc (server) + vite (UI)
npm start            # production: http://127.0.0.1:8080 (needs SmallTide up)
npm start -- --mock  # simulated engine, no GPU/weights needed
npm run dev:ui       # Vite :5173 proxying /api to :8080 (run server separately)
npm run typecheck
npm test             # vitest unit + integration (mock upstream, no GPU)
npm run smoke        # builds already required; boots --mock and walks the flows
```

Config: `STC_PORT`, `STC_HOST`, `STC_UPSTREAM_URL`/`SMALLTIDE_BASE_URL`,
`STC_DATA_DIR`, `STC_POLL_MS`, `STC_UPSTREAM_API_KEY`,
`SMALLTIDE_COMPANION_MOCK=1`, `STC_ALLOW_NONLOOPBACK=1` (explicit opt-in).

## Session workflow

1. Read this file + `docs/DEVELOPMENT_STATUS.md`; check `git status`.
2. Pick the smallest independently testable next task (see `SCRATCHPAD.md`).
3. Verify assumptions against `docs/compatibility/UPSTREAM_BASELINE.md`
   before re-investigating upstream.
4. Implement, run typecheck + tests (+ smoke when behaviour is user-facing),
   update `SCRATCHPAD.md`, `Implementations-Milestones.md`, status docs.
5. Never claim live SmallTide compatibility that is only source-verified or
   mock-tested. Verification levels: unit / mock-integration / real-upstream
   / manual / not-yet-verified — state which one you have.
