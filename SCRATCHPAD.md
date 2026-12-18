# SCRATCHPAD — Arbeitsplan (laufend gepflegt)

> Zweck: lebender Arbeitsplan für die autonome Umsetzung von `Companion-Startup.md`.
> Chronologische Entscheidungs-/Meilenstein-Historie: `Implementations-Milestones.md`.
> Aktueller Projektstatus (für neue Sessions): `docs/DEVELOPMENT_STATUS.md`, Regeln: `AGENTS.md`.

Zuletzt aktualisiert: 2026-12-18 (M0–M5 abgeschlossen)

## Startup-Datei

- `Companion-Startup.md` liegt als UTF-16 im Repo-Root (untracked, vom User abgelegt).
  Gelesen über eine UTF-8-Kopie unter `%TEMP%/opencode/Companion-Startup.utf8.md`.
  Originaldatei wird **nicht** verändert/committen ohne User-Entscheid (Encoding +
  Ablage noch zu klären — siehe Offene Fragen).

## Phase 0 — Investigation (M0) ✅

- [x] Startup vollständig gelesen (1402 Zeilen, §§1–24)
- [x] Lokales SmallTide-Checkout: `../SmallTide` @ `f36f4aa` (Fork, Merge Upstream v0.4.1), sauber
- [x] Upstream-`main` `f9173c8` (v0.4.1); Referenz `d5f74ae` ist Ancestor
- [x] PR #15: Autor `monscoro`, CLOSED/nicht gemerged, 13 Dateien +3238/−2, Head `2a6cad3`
- [x] Lizenz MIT (© Ryan Kojima 2026); PR-Autor = User → Reuse wäre erlaubt, Entscheidung: **unabhängige Implementierung** (ADR-0002)
- [x] Serveroberflächen gelesen: `server.rs`, `qwen4_server.rs`, `glm5_server.rs`, `expert_map.rs` (cli+tide), `expert_map.html`
- [x] Live-Probe: kein Server auf 8000/8080/11434/1234 → Runtime-Verifikation offen (nur source-verifiziert)
- [x] `docs/compatibility/UPSTREAM_BASELINE.md`, `CAPABILITY_MATRIX.md`
- [x] `docs/architecture/SYSTEM_OVERVIEW.md`
- [x] `docs/upstream/UPSTREAM_GAPS.md` (ST-GAP-001…017) + `CAPABILITY_REQUESTS.md`

### Kernfakten Phase 0 (Details in den beiden Compatibility-Docs)

- Alle 3 Engines: `/health`, `/v1/models`, `POST /v1/chat/completions` (SSE)
- Expert-Map nur Inkling-2/Qwen4: JSON v3, Cursors, `compact=1`; Route-Ring CAP 256, Event-Ring CAP 8192 → Lücken möglich, werden detektiert
- Sampling: Seed nur Qwen4; Inkling-2 ignoriert unbekannte Felder still; GLM ohne top_k/thinking_temp/seed
- SSE: `delta.content` / `delta.reasoning_content`, `finish_reason`, `usage`, `[DONE]`
- Keine Request-ID in Telemetry → Korrelation nur „window-only“; Route-Token = Text in den Pass gefüttert (predicts next token), ID nicht im JSON
- Auth: kein Server-Key-Check upstream; Token-Text nur Loopback-Peer → Proxy-Achtung

## Stack (ADR-0001/0003) ✅

- Node ≥20 (lokal v24), TypeScript, Vite, Vitest; Backend ohne Runtime-Deps; Vanilla-TS-Frontend
- Storage: versionierte JSON-Datei `data/store.json`, atomare Writes

## M1 — Minimal Working Companion ✅

- [x] Scaffold (`package.json`, tsconfigs, Vite, `.gitignore`)
- [x] Contracts (`engine`, `telemetry`, `experiment`, `events`)
- [x] SSE-Parser (fragmentiert/malformed) + Tests
- [x] Mock-Adapter (deterministisch, SIMULATED) + Tests
- [x] SmallTide-Adapter (Discovery, Profile, Streaming, Telemetrie) — Felder, die das Profil nicht unterstützt, werden **nicht gesendet**
- [x] Telemetry-Normalisierung (full + compact `p`) + Collector (Cursor/Dedupe/Gap/Boot/Schema) + Tests
- [x] Experiment-Store (JSON) + Tests
- [x] Server: `/api/*`, SSE-Chat-Stream mit Abort-Propagation, Proxy-Allowlist `/expert-map`+`/v1/expert-map`, Loopback-Guards
- [x] Frontend-Workspace: Chat | Expert-Map (Canvas + Stock-Iframe) | Controls (capability-gated) | Experimente/Runs/Vergleich | Capabilities
- [x] Integrationstest gegen Mock-Upstream-HTTP-Server

## M2/M3 — Recorded Experiments + Controlled Variance ✅

- [x] Run-Recorder (Collector startet vor Generation, Final-Poll, Raw+Normalized getrennt, Correlation-Quality „window-only“)
- [x] Missing ≠ 0 in Analyse/Quality eingehalten
- [x] Repeat ×N, Sweep, Prompt-Varianten als sequentielle Server-Jobs mit Fortschritt
- [x] Replay ohne Inferenz (`inferenceTriggered: false`), Export, Delete (Run/Experiment)
- [x] Vergleichsmetriken: Edit-Ähnlichkeit, Token-Jaccard, Bigram-Overlap, First-Divergence, Längen; Routing-Overlap + „observed top-k“-Entropie

## Verifikation (2026-12-18) ✅

- [x] `npm run typecheck` grün (Server + UI)
- [x] `npm test` — 6 Files, 23 Tests grün
- [x] `npm run build` grün (tsc + Vite)
- [x] `npm run smoke` — 12/12 PASS gegen `--mock`
- [x] `../SmallTide` unverändert (clean tree, siehe Milestones-Log)
- [x] Lokale Commits angelegt; **kein Push** (ohne Autorisierung)

## Doku/Release-Vorbereitung ✅ (M6 teilweise — Rest siehe DEVELOPMENT_STATUS)

- [x] `README.md`, `AGENTS.md`, `CHANGELOG.md`, `LICENSE` (MIT)
- [x] `docs/ROADMAP.md`, `docs/DEVELOPMENT_STATUS.md`
- [x] ADRs 0001 (Stack), 0002 (PR15-Reuse), 0003 (Storage)
- [x] `examples/` (README + Beispiel-Payload)

## Live-Verifikation Qwen4 ✅ (2026-12-18, :7606)

- [x] Health/Models/Profile-Erkennung, SSE inkl. Reasoning/Content, Split-Terminal-Events → **Recorder-Bug gefunden+gefixt** (`finishReason`/`usage` wurden von `[DONE]`-Null überschrieben) + Regressionstest, Live-Gegenprobe ok
- [x] Expert-Map v3 live: 40×256, k=8, compact `p`, `states_hash`-Elision, Token-Text (Loopback), `decoded_tokens`/`prefill`
- [x] Temperatur 3.0 → 400 (laut), Abort → `route_seq`-Plateau/`busy=false`
- [x] Recorded Runs: Quality `observed`, 0 Gaps (kurze Läufe), Replay/Compare/Export gegen Live-Daten ok; 4 Runs im Experiment „live-verification qwen4 :7606“ in `data/store.json`
- [x] Seed-Ehrlichkeit: gleicher Seed+Prompt → unterschiedliche Outputs beobachtet (keine Determinismus-Behauptung)
- [ ] Offen: Inkling-2/GLM-5 live, GLM-404s, Non-Loopback-Token-Sichtbarkeit, Ring-Overflow-Raten, Polling-Overhead-A/B (kontrolliert)

## M4 Slice 1 — Recorded-Run-Timeline ✅ (2026-12-18)

- [x] Reine Helfer `src/analysis/timeline.ts` + 6 Unit-Tests
- [x] Expert-Panel: Source Live/Recorded, Run-Picker (nach Experimenten gruppiert), Scrubber (Prev/Next/Range), Single-Pass (blau/red missed) + kumulativ, Label mit Seq/Pos/Token/Picks
- [x] Correlation-Caveat im Panel (window-only + Fed-in-Token-Semantik)
- [x] Shared Selection: `run.selected` aus Experiments → Timeline lädt mit; Scrubben → `timeline.positionChanged`/`token.selected`; Canvas-Klick meldet Frame-Pick + kumulative Picks
- [x] Smoke erweitert (Timeline-Controls + Routen im Run), 14/14; Live-UI auf :8080 mit neuem Build, 4 Live-Runs im Picker (größter: 263 Routen scrub-bereit)

## M4 Slice 2 — Zwei-Runs-Vergleich ✅ (2026-12-18)

- [x] Helfer: `classifyCell` (missed-Präzedenz), `pickSetAt`, `jaccardSets`, `indexFraction`/`indexAtFraction` + 7 Tests (Off-by-one im Cumulative-Pfad gefunden+gefixt)
- [x] UI: Run-B-Picker, Difference/Side-by-Side/A-only/B-only, Sync per relativer Position (Toggle → eigener B-Scrubber), Legende, Frame-Jaccard-Label, Grid-Mismatch-Fallback mit Hinweis
- [x] Canvas-Klicks kontextsensitiv (Zellklasse bzw. Seite A/B), Selection mit `comparisonRunId`
- [x] Verifikation: 37/37 Tests, Smoke 15/15, Live-UI :8080 (A 263 vs. B 118 Routen, beide 40×256, Frame-0-Jaccard ≈ 0.221 über API-Daten)

## M4 Slice 3 — Output-Alignment ✅ + M4 komplett (2026-12-18)

- [x] Recorder speichert `output.segments` (Emissionsreihenfolge, gemergt) — additive Schema-Erweiterung, Alt-Runs lesbar
- [x] Helfer `segmentsForOutput` (Fallback „angenommene Reihenfolge“ klar geflaggt) + `alignRouteToOutput` (relative Fortschritts-Schätzung, ±1 Route-Schritt Unsicherheit) + Tests
- [x] UI: Alignment-Block (Run A) mit Zeichenposition/Band/Segment/Snippet (textContent), Toggle
- [x] Verifikation: 44/44 Tests, Smoke 17/17, Live-Run `m4-slice3-check` (Segmente rekonstruieren Output exakt, Alignment an Routen-Mitte plausibel)

## Post-M4: Controls + WebResearch-Tools + Presets ✅ (2026-12-18)

- [x] Controls: reasoning_budget (Qwen4), cache_prompt, stop — capability-gegated, Wire-Tests pro Profil (unsupported wird nie gesendet); SSE `tool_calls`-Parsing + Test
- [x] WebTools serverseitig (`src/server/webtools.ts`): web_search/web_fetch/research_request; SSRF-Guard (public IPs only, keine Redirects, Caps/Timeouts), IPv6-Regex-Bug live gefunden+gefixt+getestet; API `/api/tools` nur mit `--webtools` (403 sonst), Health-Flag
- [x] Chat-Tool-Loop (≤5 Runden, Index-Merge der Fragmente, Tool-Log im Chat); Record-Modus bei Tools explizit deaktiviert + begründet (Live-Daten nicht einfrierbar)
- [x] Presets: Store-Migration + 6 Built-ins (immutable), CRUD-API, Sidebar im Experiments-Panel (Apply/Save/Update/Delete), Integrationstests
- [x] Verifikation: 64/64 Tests, Smoke 21/21, Live-Loop Qwen4: Search→Fetch(releases.rs)→Antwort mit Zitat; Companion läuft mit `--webtools` auf :8080

## Preset-Scopes + Collapse-UI ✅ (2026-12-18)

- [x] `scope: generation|experiment` im Vertrag/Store/API (+3 Experiment-Built-ins, Migration fehlender Built-ins beim Laden; Bestand → generation)
- [x] Generation-Preset-Bar in den Generation Controls (Apply/Save, einklappbar, persistiert)
- [x] Experiments-Sidebar: Tabs Generation/Experiments + Collapse; Experiments-Apply setzt persistierten Baseline-Override für Freeze + Repeat/Sweep/Varianten (Clear-Button + Anzeige-Zeile)
- [x] Capabilities-Panel einklappbar (Toggle, localStorage)
- [x] Verifikation: 65/65 Tests, Smoke 22, Live :8080 — 9 Presets (6+3), scoped CRUD auf echtem Store ok

## Layout + WebTools-UX ✅ (2026-12-18)

- [x] Generation Controls als Innenpanel zuoberst in den Experiments-Bereich verschoben (IDs stabil, Chat-Link „generation settings ↓“)
- [x] WebTools-Infoabsatz + Mouse-over-Titel pro Tool
- [x] Einzeltoggles: web_search/web_fetch default an, research_request default aus (persistiert); Loop filtert Defs, Leer-Auswahl = ohne Tools + Status-Hinweis
- [x] Verifikation: 65/65, Smoke 23 Checks, Live-UI :8080 ok

## Guided Workflow: Stepper + Run-Karten + Inspect-Tabs ✅ (2026-12-18)

- [x] Stepper ①Compose→②Freeze→③Run→④Inspect: Status (done/current/pending), „Next:“-Hinweis, Klick springt zum Ziel; Fortschritt via Draft-Input + neuem `chat.updated`-Event, Experiment-Auswahl, Run-Anzahl
- [x] Vier Run-Modus-Karten (Baseline/Repeat/Sweep/Variants) mit geplanten-Lauf-Badges (live), Accordion-Optionen (nur eine offen), immer sichtbare Start-Buttons, Dimming ohne Experiment, Settings-Quellen-Hinweis im Stage-Kopf
- [x] Freeze-Stage mit `#exp-meta` (created · N runs); Inspect-Stage mit Tabs Runs/Replay/Compare (Tab-Label mit Count, Auto-Switch: Row/Chip→Replay, Job-Start→Runs)
- [x] Verifikation: Typecheck, 75/75 Tests, Smoke 27 Checks, Live :8080 (HTML+Bundle+Health)

## Job-Feedback + Sweep-Builder + Compare Left/Right ✅ (2026-12-18)

- [x] Freeze-Feedback (Button „Freezing…“, Banner success/error, Baseline-Quelle in der Meldung); Job-Fortschrittskarte (Balken/Counts/Step/Elapsed/Chips, Live-Tabelle), Cancel-Flag im Controller + API (`/cancel`), Recorder-Callback für aktuelle Step-Anzeige
- [x] Sweep-Range-Builder (Min/Max/Step/Trials, Tick-Vorschau, Run-Schätzung, `buildSweepValues` pur + Tests, Server-Guard ≤50 Werte/finit)
- [x] Compare: A links / B rechts, Sync-Scroll (proportional), Wort-Diff-Highlight (LCS, `analysis/diff.ts` + Tests, Größen-Fallback), Reasoning-Details je Seite
- [x] Verifikation: 75/75 Tests, Smoke 24, Live :8080 (Cancel-404, Sweep-400s, Compare im Bundle)

## M5 Slice 2 — Pattern Space (PCA) ✅ (2026-12-18)

- [x] `src/analysis/pca.ts` (zentriert, Gram-Solve, Jacobi, deterministische Vorzeichen) + 11 Tests
- [x] `src/experiments/pattern-space.ts`: gemeinsames Grid, Ausschlüsse mit Grund, Fit → persistiert je Experiment, Projektion späterer Läufe
- [x] Store: `patternSpaceFits` (Migration, ein Fit je Experiment, Löschung mit Experiment) + Reconciliation hängender `running`-Läufe beim Start
- [x] API GET/POST `/api/experiments/:id/pattern-space`; UI-Tab Inspect → Pattern space (Scatter, Varianz-Balken, Punktliste, Fit-Button)
- [x] Verifikation: 109/109 Tests, Smoke 30, Live :8080; echte Daten: PC1 88,1 % trennt Wiederholungen von Sweep-Läufen
- [ ] Backlog: Prompt-Exploration entlang des Pattern Space; Fit-Performance (~1,5 s bei 9 Läufen) nur bei Bedarf optimieren

## Upstream-Absturz Issue #18 ✅ (2026-12-18)

- [x] Daten geprüft: alle 14 Läufe vom alten Boot intakt (kein failed/restart-Flag) → nichts beschädigt
- [x] Job-Bug behoben: fehlgeschlagener Lauf beendet den Job (`failed`, bei Stopp `cancelled`) statt als erledigt weiterzulaufen; Test mit injiziertem Upstream-Fehler (rot → grün)
- [x] Verbindungsanzeige prüft alle 10 s; Boot-Wechsel wird in der Expert-Map gemeldet
- [x] Verifikation: 96/96 Tests, Smoke 28, Live-Bundle :8080
- [ ] Ehrliche Grenze: roter Header / Boot-Meldung nicht im echten Browser durchgespielt (keine Browser-Automation)

## M5 Slice 1 — Routing-Feature-Extraktion ✅ (2026-12-18)

- [x] `src/analysis/features.ts` (pur): Shares je Zelle, Layer-Diversität, Co-Occurrence, Missed-Picks, `windowComplete`; `routingVector` (gemeinsames Grid), `routingSimilarity` (Cosine, Layer-TV, Jaccard)
- [x] 20 Tests: Handfälle, Ehrlichkeitsregeln, Mock-Adapter, Live-Fixture (`tests/fixtures/live-qwen4-routes.json`, Token-Text entfernt, Python-Gegenrechnung)
- [x] API `GET /api/runs/:id/routing-features` (+`?vector=1`), `routingSimilarity` im Compare; Smoke-Check
- [x] Verifikation an 14 echten Qwen4-Läufen; Cosine dominiert (0,987–1,000) → als Trennmaß ungeeignet, TV/Jaccard trennen
- [ ] Noch offen in M5: Slice 2 (PCA + Scatter-View, Fit-Kontext persistiert), Varianz-Visualisierung, routing-orientierte Prompt-Exploration; UI-Einordnung in Stepper/Inspect klären

## Nächste Schritte

- [ ] **M5-Rest**: routing-orientierte Prompt-Exploration (Startup §22 E) auf Basis des Pattern Space; danach entscheiden, ob Pattern space unter Inspect bleibt oder ein fünfter „Analyze"-Schritt wird
- [ ] **Store-Wachstum**: `data/store.json` 440 MB bei 14 Läufen (rohe Snapshots je Lauf), Lauf-Lesen ~0,3 s, ein Fit je Experiment kommt hinzu — Retention/Kompaktion vor größeren Serien entscheiden
- [ ] Live-Backlog: Inkling-2/GLM-5-Pass, Ring-Overflow, Overhead-A/B

## Offene Fragen / Blocker

- Kein Blocker. Inkling-2/GLM-5-Live-Verifikation + Overhead-Messung stehen aus (brauchen jeweilige Server/Läufe)
- `Companion-Startup.md` (UTF-16, untracked): Konvertieren/Committen/Ignorieren mit User klären — Datei wurde nicht angefasst
- `LICENSE`-Copyright-Zeile („monscoro“) bei Gelegenheit vom User bestätigen/ersetzen lassen
