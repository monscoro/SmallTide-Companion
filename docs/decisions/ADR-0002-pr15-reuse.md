# ADR-0002 — Independent chat implementation; no code copied from PR #15

- Status: accepted (2026-12-18, M0)
- Context: Startup §7/§24 require investigating the rejected SmallTide
  PR #15 chat page and verifying reuse rights before copying anything.

## Findings

- PR #15 (raspy135/SmallTide, author `monscoro` — the companion owner,
  head `pr/chat-page` in his fork) is CLOSED/unmerged. It adds a
  single-file chat page (`chat.html`) inside the inference server.
- Upstream is MIT-licensed (© Ryan Kojima, 2026). The PR author is the
  companion maintainer, so reuse *with* the MIT copyright notice would
  have been lawful.

## Decision

Do **not** copy PR #15 code. Implement the companion chat independently
as modular TypeScript over the public HTTP/SSE API (`src/ui/chat.ts`,
`src/adapters/`). PR #15 remains credited as inspiration/API-usage
reference in `docs/compatibility/UPSTREAM_BASELINE.md`.

## Rationale

- The rejection of PR #15 established that chat belongs outside the engine;
  importing its single-file page wholesale would recreate the coupling the
  companion exists to avoid.
- An independent implementation keeps the companion's contracts
  (capability-gated controls, recorded runs, telemetry correlation labels)
  first-class instead of retrofitted onto a page designed for a different
  purpose (zero-setup first generations + browser web tools).
- Rights clarity is preserved either way: nothing copied ⇒ no attribution
  obligation triggered, and upstream MIT terms remain satisfied by
  consuming the server over its public API.

## Consequences

- Features PR #15 had (browser web tools, attachments, TeX, HTML preview)
  are **not** in the companion MVP; they can be added later as companion
  features if wanted, on companion terms.
