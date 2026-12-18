# ADR-0001 — TypeScript / Node / Vite, zero runtime dependencies

- Status: accepted (2026-12-18, M0/M1)
- Context: Startup §5 suggests TypeScript + lightweight Node backend + Vite
  + local persistence, with licence to deviate via ADR. Requirements:
  portable local install, offline-capable, streaming SSE, low burden,
  testable without GPU/weights. Environment inspected: Node v24.14.0,
  npm 11.12.1 available.

## Decision

- **Backend:** TypeScript compiled with `tsc` (`dist-server/`), Node
  `node:http` + global `fetch`. **No runtime dependencies** — the only
  packages installed are devDependencies (TypeScript, Vite, Vitest,
  `@types/node`).
- **Frontend:** modular vanilla TypeScript bundled by Vite (`dist/`),
  served same-origin by the companion server. No framework: the workspace
  is a handful of panels mediated by typed contracts + a tiny event emitter;
  a framework would add weight without a demonstrated need (§3.3).
- **Tests:** Vitest unit + integration (mock upstream over real HTTP) +
  a `scripts/smoke.mjs` end-to-end walkthrough against `--mock`.
- **Dev:** `npm run dev:ui` (Vite on :5173, proxies `/api` +
  expert-map paths to the companion on :8080).

## Consequences

- `npm install && npm run build && npm start` is the whole production path;
  `npm start -- --mock` runs with no SmallTide at all.
- Node ≥ 20 required (`engines` in package.json).
- If the UI outgrows vanilla modules, a framework can be introduced behind
  the same `/api` contract without touching server/adapters.
