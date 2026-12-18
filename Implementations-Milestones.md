# Implementations-Milestones — SmallTide Companion

> Chronologisches Log der wichtigsten Entwicklungsschritte und Entscheidungen.
> Arbeitsplan (lebend): `SCRATCHPAD.md`. Projektstatus: `docs/DEVELOPMENT_STATUS.md`.
> Meilenstein-Definitionen: `Companion-Startup.md` §22 (M0–M6).

## 2026-12-18 — Start: Repo-Hülle → Phase 0 (M0)

- GitHub-Repo `monscoro/SmallTide-Companion` als leere Hülle angelegt (zunächst privat, vom User öffentlich gestellt); lokales `git init -b main` + Remote `origin` (SSH). Kein Push von Inhalten in dieser Session ohne weitere Autorisierung.
- `Companion-Startup.md` (UTF-16, 1402 Zeilen) vollständig gelesen; Arbeitsweise: Scratchpad + diese Datei parallel pflegen, SmallTide strikt read-only.
- **Upstream-Baseline ermittelt** (Details: `docs/compatibility/UPSTREAM_BASELINE.md`):
  - Lokal gelesen: `../SmallTide` @ `f36f4aa` (Fork-Stand, Merge von Upstream v0.4.1), sauberer Working Tree
  - Upstream `raspy135/SmallTide#main` @ `f9173c8` (v0.4.1); historische Referenz `d5f74ae` ist darin enthalten
  - Live-Verifikation: kein Server auf 127.0.0.1:8000/8080/11434/1234 erreichbar → alle Runtime-Aussagen als „source-verified, runtime not yet verified“ markiert
- **PR #15 ausgewertet**: geschlossener Chat-Page-PR von `monscoro` (Repo-Owner), nicht gemerged. Lizenzbasis MIT (Upstream, © Ryan Kojima 2026); PR-Autor = User.
- **Entscheidung ADR-0002**: Kein Code-Copy aus PR #15. Unabhängige modulare Chat-Implementierung über die öffentliche HTTP-API (Rechte wären ok, aber unabhängige Umsetzung vermeidet Single-File-Kopplung und hält die Architekturgrenze §3.1 sauber). PR #15 bleibt Inspiration/API-Referenz.
- **Entscheidung ADR-0001 (Stack)**: TypeScript + Node (Backend ohne Runtime-Deps, `node:http`/`fetch`), Vite fürs Frontend-Bundling, Vitest für Tests, Vanilla-TS-Frontend (kein Framework). Begründung: portable, offline lauffähig, geringe Install-Hürde; entspricht den Suggested Defaults in Startup §5.
- **Entscheidung ADR-0003 (Storage MVP)**: Versionierte JSON-Dateien unter `data/` (atomar), Experiment-Export = dieselbe JSON-Form. SQLite später möglich, wenn Query-/Skalenbedarf entsteht (kein nativer Build-Zwang im MVP).
- **Zentrale Phase-0-Befunde** (Details `CAPABILITY_MATRIX.md`):
  - Expert-Map-Telemetry nur bei Inkling-2/Qwen4 (`/v1/expert-map`, JSON v3); GLM-5 ohne diese Routen
  - Route-Ring ist auf 256 begrenzt → Recorder muss schnell genug pollen, Lücken sind möglich und werden als solche berichtet (keine künstliche Vollständigkeit)
  - `seed` nur bei Qwen4 wirksam; Inkling-2/GLM-5 ignorieren/kennen kein Seed-Feld (Inkling: unbekannte Felder werden von Serde still ignoriert) → UI kennzeichnet Seed entsprechend als unsupported
  - Keine Request-ID in Telemetry → Run↔Routing-Korrelation nur als Zeitfenster („window-only“), nie als exakte Zuordnung
- **Nächster Schritt**: M0-Dokumente fertigstellen, dann M1 skeleton (Contracts, Mock-Adapter, SSE-Parser) mit Tests, danach Server + Workspace.

## 2026-12-18 — M0 abgeschlossen: Baseline-Doku + Gap-Backlog

- `docs/compatibility/UPSTREAM_BASELINE.md` (Revisions, PR #15, HTTP-Fläche, Telemetrie-Semantik, Ring-Grenzen 256/8192, Token-Text nur Loopback) und `CAPABILITY_MATRIX.md` (Evidence-Level S/R/M strikt getrennt; aktuell: **nichts R**, d. h. keine Live-Verifikation) geschrieben.
- `docs/upstream/UPSTREAM_GAPS.md`: ST-GAP-001…017 im §18-Template (P0: Request-IDs, Token-IDs, Lifecycle-Events, Drop-Counter, Effective-Settings-Echo; P1: Discovery, GLM-Telemetry, Phasen-Tags, Streaming, Seed-Parität; P2/P3: Logprobs, Router-Logits, Hidden States, Interventionen). `CAPABILITY_REQUESTS.md` als priorisierte Kurzfassung. **Nichts davon wurde upstream eingereicht** (Autorisierung nötig).
- Korrektur unterwegs: Route-`token` im JSON ist dekodierter **Text** (oder null), nicht die ID — Normalisierung + Doku entsprechend angepasst (ID bleibt ST-GAP-002).

## 2026-12-18 — M1: Working Companion (Server + Workspace)

- Adapter-Schicht: `EngineAdapter`-Contract, SSE-Parser (fragmentiert/UTF-8-sicher), Capability-Profile pro Flavour (Seed nur Qwen4 — Inkling-2/GLM-5 bekommen das Feld gar nicht erst gesendet statt sich auf stilles Ignorieren zu verlassen), `SmallTideAdapter` (Discovery via `/health`+`/v1/models`+Expert-Map-Engine-String) und deterministischer `MockEngineAdapter` (alles als SIMULATED gelabelt).
- Telemetrie: `normalizeExpertMap` für volle und kompakte (`p`, Base64 2 Byte/Pick) Routen; Collector mit Cursors, `(boot,seq)`-Dedupe, Gap-/Bootwechsel-/Schema-Erkennung, Quality-Ableitung (observed→unsupported), ehrlicher „window-only“-Korrelation.
- Server (`src/server/app.ts`): Loopback-Bind, `/api/*` (health/capabilities/config/runtime/telemetry/chat-stream/experiments/runs/jobs/compare/export/replay), SSE-Stream mit Abort-Propagation (als client-abort gelabelt), **Proxy-Allowlist nur** `GET /expert-map` + `GET /v1/expert-map` (Stock-Page fetched same-origin → Iframe funktioniert unverändert), Host/Origin-Guards gegen DNS-Rebinding, Upstream-URL-Validierung, API-Key nur server-seitig aus Env.
- UI: Chat (Reasoning als emittierter Text gekennzeichnet, Output nur als Text gerendert), Controls capability-gated (unsupported deaktiviert + leer), Expert-Map-Canvas (Residency/Frequency, Layer-/Expert-Klick → Shared Selection), Stock-Iframe-Tab, Capabilities-Tabelle mit Evidence-Hinweisen, Verbindungsstatus inkl. Mock-Badge.

## 2026-12-18 — M2/M3: Recorded Experiments + Controlled Variance (MVP komplett)

- Datenmodell: `Experiment` (eingefrorener Input + Baseline-Settings) → `RunRecorder` erzeugt pro Ausführung einen persistierten `ExperimentRun` (Raw- + Normalized-Telemetrie getrennt, Requested vs. Effective mit Provenance, Quality/Gaps/Restart-Flags, `interventions: []` reserviert für Zukunft). Store: versionierte JSON-Datei, atomar (ADR-0003).
- Controller-Jobs sequentiell: Baseline, Repeat ×N (≤25), Sweep (ein Parameter × Werte × Trials), Prompt-Varianten (≤25, bounded). Replay ist reiner Read (`inferenceTriggered: false`, per Test gegen Zähler des Mock-Upstreams abgesichert). Vergleichsmetriken serverseitig: Text (Edit/Jaccard/Bigram/First-Divergence) + Routing (Overlap, observed-top-k-Entropie, inkl. „nicht null bei fehlenden Daten“-Regel).
- **Verifikation 2026-12-18**: `typecheck` grün; `npm test` 23/23 (Unit: SSE, Normalisierung, Collector, Analyse, Store; Integration: Companion ↔ Mock-Upstream inkl. Recording/Repeat/Vergleich/Export/Origin-Guard); Build grün; Smoke 12/12 gegen `--mock`; `../SmallTide` Working Tree unverändert sauber (nur gelesen).
- **Ehrlichkeitsgrenze**: Alle Runtime-Aussagen zu echtem SmallTide sind *source-verified*; Live-Verifikation steht aus (kein Server erreichbar) und ist die nächste Aufgabe vor M4 (Checkliste in `CAPABILITY_MATRIX.md`).
- Lokale Commits angelegt (siehe `git log`), **kein Push** — Repo auf GitHub bleibt leere Hülle, bis der User einen Push freigibt.

## 2026-12-18 — Live-Verifikation Qwen4 (:7606) + Terminal-Event-Bugfix

- Ein Stock-Qwen4-35B-A3B-Server lief auf `127.0.0.1:7606` und wurde als Test-Orakel genutzt (nur API-Nutzung, SmallTide unverändert). Companion-Oberfläche per `--upstream http://127.0.0.1:7606` dagegen gefahren; Experiment „live-verification qwen4 :7606“ mit 4 Runs in `data/store.json` (131–263 Routen/Run, Quality `observed`, 0 Gaps bei kurzen Läufen, 250-ms-Polling).
- Runtime-bestätigt (S→R für Qwen4): `/health` minimal `{status, model}`; `/v1/models` mit `context_length/max_model_len`, ohne `owned_by`; Expert-Map v3 mit 40×256, `k=8`, `compact=1`, `states_hash`-Elision, `tokens_shown=true` + Token-Text für Loopback, `decoded_tokens`/`prefill`; Temperatur 3.0 → HTTP 400 (laute Validierung); Client-Abbruch → `route_seq`-Plateau + `busy=false` (indirekte Evidenz, eine Beobachtung).
- **Echter Bug gefunden & gefixt:** Qwen4 sendet Terminal-Events getrennt (Finish-Chunk, Usage-Chunk, `[DONE]`); der Recorder überschrieb `finishReason`/`usage` mit späteren Nullwerten. Fix: Terminal-Events werden gemergt (null überschreibt nie echt), Regressionstest `tests/unit/recorder.test.ts`, Live-Gegenprobe mit `finishReason=stop` + Usage im Record bestätigt. Teststand danach: 24/24.
- Ehrlichkeits-Checks gegen Live-Daten: Kurze Budgets können komplett im Reasoning enden (`finish=length`, 0 Content — Modellverhalten, kein Companion-Fehler); gleicher Seed (42) + Prompt ergab trotzdem unterschiedliche Outputs (311 vs. 730 Tokens) → Seed-Akzeptanz ≠ Determinismus, wird nirgends behauptet. Polling-Overhead bleibt ungemessen (kein kontrolliertes A/B) — auf der Backlog-Liste.
- Details: `CAPABILITY_MATRIX.md` („Live verification“), `UPSTREAM_BASELINE.md` (Addendum), `DEVELOPMENT_STATUS.md`. Lokaler Commit, kein Push.
- **Nächster Schritt:** M4 Slice 1 (Recorded-Run-Timeline im Expert-Map-Panel; die Live-Recordings dienen als Fixtures).

## 2026-12-18 — M4 Slice 1: Recorded-Run-Timeline im Expert-Map-Panel

- Ausgangslage: Live-Canvas + Stock-Iframe vorhanden, Runs mit normalisierten Routen im Store; fehlte der Offline-Zugriff der Map auf Recordings.
- Umsetzung: Quellen-Umschalter *Live / Recorded Run* im Expert-Panel. Recorded-Modus lädt Run-Details (`GET /api/runs/:id`), gruppierte Run-Auswahl nach Experimenten, Scrubber (Prev/Next + Range) über `telemetry.routes`, Single-Pass-Ansicht (blau = gepickt, rot = missed/skipped) oder kumulativ bis zur Position; Label mit Index/Seq/Pos/Token-Text/Pick-Z counts. Die Correlation-Caveat (`window-only` + Hinweis „Token wird in den Pass gefüttert und sagt das nächste Token vorher“) wird direkt im Panel gerendert, nicht nur im Run-Detail.
- Shared Selection verdrahtet: Run-Klick im Experiments-Panel (`run.selected`) lädt denselben Run in der Timeline (wenn Recorded aktiv bzw. als Kandidat); Scrubben emittiert `timeline.positionChanged` + `token.selected`; Canvas-Klick im Recorded-Modus meldet Pick-Status im Frame + kumulative Picks bis hierher. Layer-Optionen werden modusabhängig aus Snapshot- bzw. Recording-Dimensionen gebaut.
- Reine Helfer in `src/analysis/timeline.ts` (`summarizeRoute`, `cumulativePickCounts`, `clampTimelineIndex`, `recordedGridDims`) mit 6 Unit-Tests; Smoke um Timeline-Controls + „Run trägt Routen für die Timeline“ erweitert.
- **Verifikation:** Typecheck grün, 30/30 Tests, Build grün, Smoke 14/14; Live-Gegenprobe über die neu gestartete UI (8080 gegen :7606): Timeline-Controls im HTML, 4 Live-Runs im Picker, größter Run mit 263 Routen (320 Picks/Route, 40×256-Grid) scrub-bereit. Companion läuft mit neuem Build weiter auf :8080.
- **Nächster Schritt:** M4 Slice 2 — Zwei-Runs-Vergleich in der Timeline (synchron scrubben / Differenzen hervorheben), gespeist aus den vorhandenen Overlap-Metriken.

## 2026-12-18 — M4 Slice 2: Zwei-Runs-Vergleich in der Timeline

- Design-Entscheidungen: Sync erfolgt über **relative Position** (Index-Fraktion), nicht absolute Indizes — unterschiedlich lange, nur fenster-korrelierte Recordings haben keine beweisbare Index-Alignment; absolute Paarung würde falsche Exaktheit suggerieren. Unterschiedliche Grid-Dimensionen (z. B. andere Modelle) → kein Fake-Overlay, sondern Side-by-Side mit explizitem Hinweis im Label.
- UI: Vergleichs-Run-B-Picker, Ansichten *Difference Map / Side by side / A only / B only*, Sync-Toggle (aus = eigener B-Scrubber), Legende (both/onlyA/onlyB/missed), Label mit beiden Positionen/Seqs + Frame-Pickset-Jaccard (kumulativ-aware) + B-Telemetrie-Qualität. Canvas-Klicks melden im Difference-Modus die Zellklasse, im Side-by-Side die jeweilige Seite; Selection emittiert `comparisonRunId` mit.
- Pure Helfer erweitert (`classifyCell`, `pickSetAt`, `jaccardSets`, `indexFraction`/`indexAtFraction`) + 7 Tests. Dabei einen Off-by-one im kumulativen `pickSetAt` gefunden+gefixt (Test fing ihn sofort). Missed-Picks behalten im Difference-Map Rot-Präzedenz statt wie normale Picks auszusehen; im kumulativen Modus ist Missed nicht darstellbar (im Label vermerkt über „cumulative sets“).
- **Verifikation:** Typecheck grün, 37/37 Tests, Build grün, Smoke 15/15; Live-Gegenprobe auf :8080 (neuer Build): Compare-Controls im UI, Live-Runs A=`post-fix-check` (263 Routen) vs. B=`repeat-1` (118 Routen), beide 40×256 → Difference-Map aktivierbar, Frame-0-Jaccard über API-Daten ≈ 0.221.
- **Nächster Schritt:** M4 Slice 3 (Output↔Route-Alignment nur relativ/approximativ, mit Unsicherheits-Anzeige) oder direkt M5-Slice 1 (Feature-Vektoren + PCA Pattern Space).

## 2026-12-18 — M4 Slice 3 + M4-Abschluss: Output-Alignment (ehrlich approximativ)

- Recorder-Erweiterung: `output.segments` (Emissionsreihenfolge, gleiche Kind aufeinanderfolgend gemergt) wird jetzt in jedem Run gespeichert — additive Schema-Ergänzung, alte Runs bleiben lesbar. Vertrag in `contracts/experiment.ts` (`OutputSegment`), Recorder-Test um Segment-Sequenz erweitert.
- Alignment-Helfer (`segmentsForOutput`, `alignRouteToOutput`): Abbildung Route-Index → Output-Zeichenposition ausschließlich über relative Fortschritts-Fraktion, mit Unsicherheit ≈ ein Route-Schritt in Zeichen. Begründung im Code dokumentiert: keine Request-IDs (ST-GAP-001), keine Token-IDs für Output-Text (ST-GAP-002), Fed-in-Token-Semantik, ausgelassene Speculative-Rows → jede schärfere Zuordnung wäre Fabrikation.
- UI: Alignment-Block im Expert-Panel (Run A): geschätzte Zeichenposition ± Band, Segment-Index/Kind, Snippet-Fenster mit ▸-Marker (nur textContent, nie HTML), Hinweis ob Emissionsreihenfolge aufgezeichnet oder für Alt-Runs angenommen wurde.
- **Verifikation:** 44/44 Tests, Smoke 17/17 (inkl. Segment-Check am Mock-Run), Live-Gegenprobe: neuer Recorded Run (`m4-slice3-check`, 407 Completion-Tokens) mit Segmenten `[reasoning 467, content 467]`, Rekonstruktion von Content/Reasoning exakt, Alignment an der Routen-Mitte landet plausibel am Segment-Übergang.
- **M4 damit komplett:** Timeline (Slice 1), Zwei-Runs-Vergleich (Slice 2), Alignment (Slice 3) — plus durchgängig Shared Selection. Restlimitationen sind Upstream-Gaps, keine Companion-TODOs mehr in M4.
- **Nächster Schritt:** M5 Slice 1 (Routing-Feature-Extraktion als reines Analysis-Modul + Tests).

## 2026-12-18 — Post-M4: Controls-Erweiterung, WebResearch-Tools, Presets

- **Generation Controls erweitert:** `reasoning_budget` (nur Qwen4, Capability `param.reasoningBudget` neu in allen Profilen), `cache_prompt`-Toggle, Stop-Sequenzen (Komma-getrennt). Wire-Gating per Profil unit-getestet (Inkling: kein `seed`/`reasoning_budget`; GLM: nur temp/top_p/max_tokens/cache). SSE-Parser um `delta.tool_calls`-Fragmente erweitert.
- **WebResearch-Tools (opt-in, `--webtools`/`STC_WEB_TOOLS=1`, default aus):** serverseitige Ausführung (`src/server/webtools.ts`) von `web_search` (DuckDuckGo HTML, best-effort-Parsing), `web_fetch` (öffentliche Seiten → Text, Redirects werden nicht gefolgt), `research_request` (Wikipedia-OpenSearch, arXiv-API, HN-Algolia). SSRF-Guard: nur http(s), keine Credentials, Host muss ausschließlich auf öffentliche IPs auflösen (Rest-TOCTOU im Code dokumentiert), Timeouts + Byte/Char-Caps. Chat-Loop im UI assembliert gestreamte Tool-Calls (Index-Merge), führt sie sequentiell aus, speist Ergebnisse als `tool`-Messages zurück (max. 5 Runden); Tool-Aktivität wird im Chat geloggt. **Bewusst nicht in Recorded Experiments:** Live-Daten sind nicht einfrierbar — UI sagt das explizit statt still zu scheitern.
- **Live-Verifikation der Tools:** Search + Wikipedia lieferten Echt-Ergebnisse; Fetch auf `127.0.0.1:7606` wurde verweigert; voller Loop: Suche „latest stable Rust“ → Fetch releases.rs (12.046 Zeichen extrahiert) → Antwort „1.100.1“ mit Quellentitel. Dabei ein Guard-Bug gefunden+gefixt: IPv6-Regex verlangte 2 statt 4 Hex-Ziffern im ersten Hextet und lehnte legitime Global-Unicast-Adressen (GitHub Pages/Fastly) ab — Regressionstests mit echten Präfixen ergänzt.
- **Settings-Presets:** Store um `presets` erweitert (Migration: Alt-Stores bekommen Built-ins beim Laden), 6 Built-ins read-only (409 bei Modify/Delete, Save-as ist der Weg), eigene Presets mit CRUD + Namens-Eindeutigkeit. API `/api/presets`. UI: linke Sidebar im Experiments-Panel mit Apply/Save current/Update/Delete; Apply schreibt in die Generation Controls (diese gelten für Chat + neu eingefrorene Experimente).
- **Verifikation:** Typecheck grün, 64/64 Tests (13 Files), Build grün, Smoke 21/21 (inkl. Tools-aus-403 und Preset-Seeding). Companion läuft mit `--webtools` auf :8080 gegen :7606.

## 2026-12-18 — Preset-Scopes (Generation/Experiments), Collapse-UI

- Nutzerfeedback umgesetzt: Capabilities-Panel einklappbar (Toggle im Panel-Header, Zustand in localStorage), Presets beidseitig einklappbar (Generation-Bar in den Controls + Experiments-Sidebar; Sidebar-Kollaps lässt das Experiments-Grid auf volle Breite wachsen).
- **Zwei Preset-Scopes:** `SettingsPreset.scope: generation|experiment` (Migration: Alt-Einträge → generation; fehlende Built-ins werden beim Laden ergänzt — Live-Store erhielt die 3 neuen Experiment-Built-ins automatisch, Gesamt jetzt 9). Generation-Tab wirkt auf die Controls (zusätzlich eigene Preset-Bar im Generation-Controls-Panel mit Apply/Save); Experiments-Tab setzt einen persistierten **Baseline-Override** (`state.experimentBaseline`, localStorage), den Freeze sowie Repeat/Sweep/Varianten als Settings nutzen — entkoppelt von späteren Control-Tweaks, mit sichtbarer Anzeige + Clear-Button im Panel. Das Baseline-Endpoint selbst bleibt unverändert (server-seitig gefrorene Settings).
- **Verifikation:** Typecheck grün, 65/65 Tests (Scope-Assertions in Store/Integration), Smoke 22 Checks inkl. neuer UI-Elemente, Live-Probe auf :8080: UI-Elemente vorhanden, Presets-API liefert 6 generation + 3 experiment Built-ins, scoped Create/Delete auf dem echten Store ok (Test-Preset wieder entfernt). Companion läuft neu auf :8080 (`--webtools`).

## 2026-12-18 — Layout: Controls in Experiments; WebTools-Info + Einzelschalter

- **Generation Controls in den Experiments-Bereich verschoben** (als Innenpanel an dessen Anfang; IDs unverändert, JS unberührt): konsequent, weil dieselben Regler Chat-Settings und Experiment-Baselines/Sweep-Werte liefern. Workspace-Grid entsprechend angepasst, Chat verlinkt zu „generation settings ↓“ im Experiments-Panel.
- **WebTools-Hilfe wie auf der alten Chat-Seite:** sichtbarer Infoabsatz im Chat (nur bei `--webtools`) + Mouse-over-Titeltexte pro Tool (Zweck jeder Funktion) am Toggle selbst.
- **`research_request` separat schaltbar:** Einzeltoggles `web_search` ✓ / `web_fetch` ✓ / `research_request` ✗ (Defaults; Auswahl persistiert in localStorage, Zeile erscheint nur bei aktivem Master-Toggle). Der Chat-Loop filtert die Tool-Definitionen entsprechend; bei leerer Auswahl wird ohne Tools gesendet und das im Status vermerkt (statt still). Der Server-Flag `--webtools` bleibt das Master-Gate.
- **Verifikation:** Typecheck grün, 65/65 Tests, Build grün, Smoke 23 Checks (inkl. „Controls jetzt in Experiments“ + neue Toggle/Info-IDs); Live-UI auf :8080 geprüft (Server liest dist/ pro Request, kein Neustart nötig).

## 2026-12-18 — M5 Slice 2: Routing Pattern Space (PCA) + Inspect-Tab

- **Einordnung (Nutzer entschieden):** PCA kommt unter **Inspect** als
  eigener Tab; ein fünfter „Analyze"-Schritt wird erst erwogen, falls sie
  eigenständig mehr trägt.
- **Reine Mathematik `src/analysis/pca.ts`:** zentrierte PCA über dichte
  Layer×Experten-Share-Vektoren. Gelöst über die N×N-Gram-Matrix (Läufe ≪
  Features): Eigenwerte/-vektoren per zyklischem Jacobi, Achsen in
  Feature-Space als Σ qᵢ(xᵢ−mean)/√λ. Determinismus-Test: Vorzeichen
  konventionsbasiert (größter Betrag positiv), wiederholtes Fitten
  bit-identisch, umgekehrte Eingabereihenfolge bis auf 1 ulp gleich.
  Zentrierung ist inhaltlich wichtig: unzentriert dominieren fast immer
  geroutete Experten (Cosine ≈ 1 überall, siehe Slice 1).
- **Fit-Baustein `src/experiments/pattern-space.ts`:** gemeinsames Grid
  (Expertenzahl muss übereinstimmen, Zeilenzahl = Maximum), nur
  abgeschlossene Läufe mit Routing; alles andere wird mit Grund
  ausgeschlossen (Status, keine Routen, unbekanntes Grid, anderes Grid).
  Ein Fit wird **je Experiment** persistiert (`patternSpaceFits` im Store:
  Grid, gefittete Run-IDs, Ausschlüsse, Eigenwerte, Varianzanteile, Mittelwert
  und Achsen auf 9 Nachkommastellen gerundet) → spätere Läufe werden in
  denselben Raum projiziert, ein Refit ersetzt den alten (begrenztes
  Wachstum). `deleteExperiment` entfernt den Fit mit.
- **API:** `GET /api/experiments/:id/pattern-space` (gespeicherter Fit +
  Projekte aller aktuellen Läufe, nicht projektierbare mit Grund) und
  `POST …/pattern-space` (Fit über alle geeigneten Läufe, 201, 400 bei <2
  Läufen). Reine Lesezugriffe auf Aufnahmen, keine Inferenz.
- **UI (Inspect → Pattern space):** Scatter PC1/PC2 auf Canvas (gefüllt =
  am Fit beteiligt, hohl = später projiziert, roter Ring = nicht
  abgeschlossen), Achsen mit Varianzanteil, Ursprung = mittleres
  Routing-Muster, Varianz-Balken je Komponente, klickbare Punktliste (Klick
  → Replay), Fit/Refit-Button. Epistemic-Note im Panel.
- **Live-Befund (nur lesend im Speicher gerechnet, nichts in den Store
  geschrieben):** „Selbstaufkunft-Varianz" (9 Läufe, 40×256) → PC1 88,1 %,
  PC2 10,9 %; PC1 trennt Baseline/Wiederholungen (negativ) von den
  Temperatur-0,1-Sweep-Läufen (positiv) — dasselbe Muster wie aus Slice 1
  (Abstand/Jaccard), jetzt 2D. Fit-Dauer ~1,5 s für 9 Läufe.
- **Dabei gefunden:** ein Lauf aus dem Absturzfenster stand dauerhaft auf
  `running` (0 Routen, nie finalisiert). Neu: Beim Start markiert der
  Companion solche Überreste als `failed` (`cancelledVia:
  "companion-restart"`, explizite Begründung) — Jobs leben nur im Speicher,
  ein neu gestarteter Prozess kann keinen Lauf fortsetzen. Live verifiziert
  (Startlog + Status danach).
- **Verifikation:** 109/109 Tests (11 neue PCA-Tests, Store-Tests für
  Reconciliation und Fit-Persistenz, Integration: Fit → Re-Read → später
  Lauf projiziert → 400 ohne Läufe), Smoke 30 Checks, Typecheck/Build,
  Live :8080 (Tab/Bundle vorhanden, GET ohne Fit schreibt nichts).

## 2026-12-18 — Upstream-Absturz (Issue #18): Prüfung + Job-/Verbindungs-Fix

- **Auslöser:** SmallTide stürzte ab (HIP 719 / GPU-Kontextverlust, Issue
  raspy135/SmallTide#18) und wurde neu gestartet. Upstream läuft danach mit
  neuem Boot (`1797585521057` → `1797591603037`), Routen-Zähler bei 0.
- **Daten geprüft:** Alle 14 aufgezeichneten Läufe stammen vom alten Boot,
  sind abgeschlossen, keiner fehlgeschlagen oder als vermuteter Neustart
  markiert → keine Messung beschädigt. (Der letzte Lauf mit 2 Lücken war
  schon vorher als `partially_observed` markiert.)
- **Gefundener Bug (Job):** Der Recorder speichert einen fehlgeschlagenen
  Lauf und gibt ihn zurück, statt zu werfen. Der Controller zählte ihn als
  erledigt (`completed++`) und startete den nächsten Schritt → ein Repeat
  gegen einen toten Server hätte alle Schritte abgefeuert und am Ende
  „completed" gemeldet. Erst mit Fehler-Injektion im Fake-Upstream als
  Test reproduziert (rot: erwartet „failed", erhalten „completed"), dann
  behoben: Erster nicht abgeschlossener Lauf beendet den Job als `failed`
  (bzw. `cancelled` bei Stopp-Anforderung) mit Lauf-Label + Fehler; keine
  weiteren Schritte. Abschluss setzt nur noch `running → completed`.
- **Oberfläche:** Verbindungsanzeige prüft alle 10 s nach (vorher nur bei
  Connect/Refresh) → abgestürzter Server wird im Header rot, ohne manuelles
  Zutun. Ein Boot-Wechsel zeigt jetzt eine explizite Meldung in der
  Expert-Map („engine restarted: boot alt → neu · live counters reset
  (recorded runs are unaffected)") statt stillem Zurücksetzen der Zähler.
- **Verifikation:** 96/96 Tests (inkl. neuem Job-Fehler-Test), Smoke 28,
  Build, Typecheck; Live :8080 Bundle-Check (`setInterval(...,1e4)` und
  Boot-Meldung im minifizierten Bundle). Der rote Header wurde nicht in
  einem echten Browser durchgespielt (keine Browser-Automation hier) — nur
  als Bundle + Serverpfad verifiziert.

## 2026-12-18 — M5 Slice 1: Routing-Feature-Extraktion (pur) + API

- **Umfang (Arbeitsplan):** reines Analyse-Modul + Tests gegen Live- und
  Mock-Fixtures, bewusst **noch keine UI** (die kommt mit Slice 2). Der
  Schritt wurde nach den UI-Überarbeitungen (Stepper/Karten/Tabs)
  angegangen, damit Slice 2 dort direkt andocken kann.
- **Modul `src/analysis/features.ts`:** `extractRoutingFeatures` liefert je
  (Layer, Experte) die mittlere Routing-Masse pro Pass (`share`, bei
  normalisiertem Top-k summiert sich ein Layer auf ≈ 1), je Layer
  Abdeckung/Entropie, Co-Occurrence innerhalb eines Layers je Pass mit
  Jaccard, Missed-Pick-Anteil sowie `windowComplete` (true = beobachtet und
  lückenlos, false = Lücken/teilweise, null = nicht angegeben).
  `routingVector` baut den dichten zeilenweisen Vektor über ein gemeinsames
  Grid (wirft bei Grid-Mismatch, statt Zellen stillschweigend zu
  verwerfen); `routingSimilarity` liefert Cosine, mittleren
  Total-Variations-Abstand pro Layer sowie Layer-/Gesamt-Jaccard.
- **Ehrlichkeitsregeln umgesetzt:** keine Aufzeichnung → `null`, nie 0;
  ein nicht beobachteter Experte ist nur bei vollständigem Fenster als
  „nicht gewählt“ lesbar; Missed Picks werden gezählt, nicht versteckt;
  Notes nennen Top-k-Truncierung, window-only-Korrelation und „Share ≠
  semantischer Beitrag“.
- **Tests (20):** exakte Handfälle (Shares, Entropie, Coverage, Jaccard,
  Missed, Reihenfolge-Invarianz), Ehrlichkeitsfälle, Vektor/Grid-Mismatch,
  Similarity (identisch/disjunkt/leer), Mock-Adapter-Routen (erst nach
  Generierung vorhanden; ~5 % Missed; nicht normalisiert) und ein
  committedes **Live-Fixture** (`tests/fixtures/live-qwen4-routes.json`:
  je 8 Routen aus zwei echten Qwen4-Aufnahmen, Token-Text entfernt, 62 KB),
  dessen Erwartungswerte unabhängig in Python gerechnet wurden.
  Während der Arbeit haben die Tests mehrfach fehlerhafte Annahmen von mir
  aufgedeckt (Zellen zählen pro Layer, Mock hat vor Generierung keine
  Routen, Fake-Upstream im Integrationstest meldet ein anderes Grid als der
  Mock-Adapter) — die Erwartungen wurden am Verifikationsstand korrigiert,
  nicht das Modul passend gebogen.
- **API:** `GET /api/runs/:id/routing-features` (reiner Lesezugriff, nie
  Inferenz; `?vector=1` liefert den dichten Vektor), `routingSimilarity`
  zusätzlich in der Compare-Antwort. Smoke-Check ergänzt (28 Checks).
- **Verifikation an echten Daten** (14 aufgezeichnete Qwen4-Läufe, :8080):
  Baseline/Wiederholungen vs. Sweep-Läufe trennen klar nach Layer-Abstand
  (0,00–0,04 vs. 0,11–0,13) und Layer-Jaccard (0,985–1,000 vs. 0,785–0,799),
  **Cosine dagegen für alle Paare 0,987–1,000** — dominiert von fast immer
  gerouteten Experten (z. B. Layer 35/Experte 247, Share ≈ 0,33; Paar
  Layer 34 E21+E120 in jedem Pass). Cosine ist damit als Trennmaß
  ungeeignet; als dokumentierte Eigenschaft + Test festgehalten. Das ist
  eine Assoziation zwischen Laufgruppen — ob sie vom Parameter oder von den
  unterschiedlichen erzeugten Texten herrührt, ist mit window-only-Korrelation
  nicht entscheidbar.
- **Nebenbefunde:** (1) `repeat-2` und `repeat-3` sind feature-identisch —
  geprüft: unterschiedliche Routenfenster (Seq 2120–2575 vs. 2512–2967), aber
  identischer Output-Text; gleiches Seed+Prompt ergab hier zweimal dieselbe
  Antwort (keine Determinismus-Aussage, eine Beobachtung). (2) Nach
  Umschreiben auf Integer-Schlüssel + Merge-Join identische Werte, Antwort
  ~30 % schneller (~0,3–0,44 s). (3) `data/store.json` ist 440 MB groß
  (14 Läufe, rohe Snapshots); ein einzelner Lauf-Lesevorgang kostet ~0,3 s —
  Retention/Kompaktion vor größeren Serien klären (Backlog).
- **Nächster Schritt:** M5 Slice 2 — PCA *Routing Pattern Space* (gemeinsam
  gefittete Projektion, Fit-Kontext persistiert) + Scatter-View; zuerst
  Einordnung in den geführten Workflow klären.

## 2026-12-18 — Guided Workflow: Stepper, Run-Karten, Inspect-Tabs

- **Auslöser:** „Lasst uns den Ansatz mit den Schritten neu überdenken —
  interaktiveres Erlebnis, intuitiveres Interface, visuell erfassbarer
  Workflow.“ Struktur vom Nutzer bestätigt: Stepper + Karten, Modus-Karten.
- **Workflow-Stepper** (`#workflow-stepper`) oben im Experiments-Panel:
  ① Compose → ② Freeze → ③ Run → ④ Inspect als Pillen mit Status
  (done = grün, current = akzent + `aria-current`, pending = neutral),
  kontextabhängiger „Next: …“-Hinweis (z. B. „type a prompt in the chat
  (sending is optional)“ → „title the chat and freeze it“ → „start with
  Baseline, then Repeat / Sweep / Variants“ → „N runs recorded — replay
  one, or pick two to compare“ → „✓ workflow complete“). Klick auf eine
  Stufe scrollt zum Ziel (`scrollIntoView`, Compose → Chat-Panel).
  Fortschritt: Draft/Chat-Nachrichten (neues Typed-Event `chat.updated`
  aus `chat.ts`, zusätzlich `input`-Listener auf dem Prompt-Feld),
  ausgewähltes Experiment, Run-Anzahl (≥1 bzw. ≥2 für Compare).
- **Run-Modi als vier Karten** (`.run-modes`, Auto-Fit-Grid): Baseline ▶,
  Repeat 🔁, Sweep 📊, Prompt variants ✏ — jede mit Kurzbeschreibung,
  **geplanter-Lauf-Badge** (1 run / N runs / „value × trials = runs“ /
  variants count, live aktualisiert; Sweep-Badge zeigt auch „invalid
  range“) und primärer Start-Button. Optionen klappt der Karten-Kopf auf
  (Accordion, nur eine offen, `aria-expanded`); Start-Buttons bleiben
  immer sichtbar im Fuß. Ohne ausgewähltes Experiment sind Karten
  visuell gedimmt (`.unavailable`). Stage-Kopf zeigt, welche Settings
  Repeat/Sweep/Variants nutzen (Experiment-Preset vs. Generation
  Controls).
- **Freeze-Stage** (`#freeze-stage`, „2 · Freeze“) bündelt Titel,
  Freeze-Button, Experiment-Auswahl + neue Meta-Zeile (`#exp-meta`:
  „created … · N runs“), Export/Delete.
- **Inspect-Stage mit Tabs** (`#inspect-stage`, „4 · Inspect“): Runs
  (Tabelle, Tab-Label mit Run-Anzahl) / Replay / Compare. Tab-Wechsel
  automatisch: Tabellenklick und Progress-Chips → Replay; Job-Start →
  Runs (Tabelle füllt live). Compare-Tab mit Title-Hinweis „needs at
  least two runs“.
- **Verifikation:** Typecheck grün, 75/75 Tests, Smoke 27 Checks (neu:
  Stepper/Karten/Tabs im HTML, Stepper-Logik im Bundle), Live :8080 —
  alle 17 neuen Elemente im ausgelieferten HTML, Stepper- und
  Tab-Logik im Bundle, Health ok (Qwen4 upstream).

## 2026-12-18 — Job-Feedback/Fortschritt, Sweep-Builder, Compare Left/Right

- **Feedback-Lücke geschlossen:** Freeze ohne Rückmeldung war der Auslöser. Neuer Feedback-Banner (`#exp-feedback`, success/error/info) über den Job-Buttons + Button-Zustand „Freezing…" beim Freeze (inkl. Meldung, ob Baseline aus Preset oder Controls stammt). Baseline/Repeat/Sweep/Varianten zeigen jetzt eine Fortschrittskarte: Titel/Status, Balken, `completed/total`, aktuelles Step-Label (vom Recorder-Callback `onRunCreated` in den Job geschrieben), Elapsed, klickbare Run-Chips; die Runs-Tabelle aktualisiert sich während des Jobs (laufende Rows sichtbar). **Stoppen** möglich: `POST /api/jobs/:id/cancel` setzt ein Flag — der laufende Run endet, danach stoppt der Job mit Status `cancelled` (kein hartes Abortieren mitten in der Generierung).
- **Sweep-Builder statt Komma-Liste:** Parameterwahl mit Defaults pro Parameter (inkl. neu `reasoning_budget`), Min/Max/Schritt/Trials, Live-Vorschau als Tick-Skala mit Wertelabels + Text „N Werte × Trials = M Runs“, Validierung (Schritt>0, Max≥Min, ≤50 Werte — serverseitig zusätzlich erzwungen, Nicht-Zahlen abgelehnt). Reine Logik `buildSweepValues` (Float-Bereinigung, Integer-Modus) unit-getestet.
- **Compare Left/Right:** Antworten A (links) und B (rechts) in synchron proportional scrollenden Spalten, optionalem Wort-Diff-Highlighting (LCS über Wort-Tokens; nur-in-A rot, nur-in-B grün, bei zu großen Texten Fallback auf Klartext mit Hinweis), Reasoning je Seite aufklappbar. Reine Diff-Logik `analysis/diff.ts` mit Tests (DP-Obergrenze 4M Zellen). Die Expert-Map-Timeline hatte Side-by-Side bereits (Slice 2) — jetzt auch der Text-Vergleich direkt vergleichbar.
- **Verifikation:** Typecheck grün, 75/75 Tests, Smoke 24 Checks (inkl. Bundle-Check für Compare-UI), Live: Cancel-404 + Sweep-Validierungen (51 Werte / Nicht-Zahl → 400) gegen :8080 geprüft, Compare-UI im Live-Bundle nachgewiesen.

## Meilenstein-Status

| Meilenstein | Inhalt (Kurz) | Status |
|---|---|---|
| M0 | Investigation & Foundation | ✅ 2026-12-18 |
| M1 | Working Companion | ✅ 2026-12-18 (live-Verifikation ausstehend) |
| M2 | Recorded Experiments | ✅ 2026-12-18 |
| M3 | Controlled Variance | ✅ 2026-12-18 (v0.1.0) |
| M4 | Interactive Expert Map | ✅ Komplett 2026-12-18 (Slices 1–3: Timeline, Vergleich, Alignment) |
| M5 | Routing-Pattern Analysis | ✅ Slice 1 (Feature-Extraktion pur + API) · Slice 2 (PCA Pattern Space + Inspect-Tab, persistierter Fit) · Prompt-Exploration als Backlog |
| M6 | Documentation & Release Readiness | 🔄 v0.1.0-Doku fertig; Live-Verifikation + Beispiel-Experimente offen |
