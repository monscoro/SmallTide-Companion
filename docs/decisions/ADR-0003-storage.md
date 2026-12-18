# ADR-0003 — Versioned JSON file store for the MVP (SQLite deferred)

- Status: accepted (2026-12-18, M1/M2)
- Context: Startup §5 suggests "SQLite or a simple versioned local
  persistence mechanism". The recorded experiment is the primary data
  object (§10) and must be exportable/replayable verbatim.

## Decision

Persist experiments + runs in a single versioned JSON document
(`data/store.json`, `schemaVersion: 1`) via `JsonExperimentStore`:
atomic tmp+rename writes, load-once in-memory document, refuse-to-load on
corrupt shape (never silently discard recordings). The export format is
the same JSON shape, so an exported file is a first-class reproducible
artifact.

## Rationale

- Single-user, local, loopback research tool: write volume is one record
  per generation run; query needs are "list by experiment", "get by id".
  A JSON document is fully sufficient and human-inspectable.
- Avoids a native dependency (better-sqlite3 et al.) and its platform
  build burden at install time — ports the "low installation burden" rule.
- SQLite remains available later behind the store interface if scale or
  concurrent writers ever demand it; callers never see the file format.

## Consequences / risks

- Whole-document rewrites per mutation: fine at MVP scale (hundreds of
  runs), revisit if recordings grow to thousands of runs with large raw
  telemetry. Raw-snapshot retention is already bounded in the collector.
- `data/` is gitignored; deletion = delete the directory (documented in
  README). Corrupt-store behaviour is an explicit error, covered by tests.
