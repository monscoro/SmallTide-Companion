import { api } from "./api.js";
import { el, type CompanionState } from "./state.js";

interface SnapshotShape {
  schemaVersion?: number;
  boot?: string | number;
  model?: string;
  engine?: string;
  stale?: boolean;
  simulated?: boolean;
  tokensShown?: boolean;
  layers?: number[];
  expertsPerLayer?: number;
  states?: string[] | null;
  routeSeq?: number;
  busy?: boolean;
  quality?: string;
  routes?: Array<{
    seq: number;
    pos?: number;
    picks?: Array<{ layerRow: number; layer?: number; expert: number; sharePermille: number; missed: boolean }>;
  }>;
}

const STATE_COLORS = ["#39424a", "#3f7d4e", "#c98a2d", "#4f9dde"];

export function initExpertMap(state: CompanionState): void {
  const canvas = el<HTMLCanvasElement>("expert-canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  type Ctx = NonNullable<typeof ctx>;
  const drawing: Ctx = ctx;
  const metaEl = el("expert-meta");
  const selectionEl = el("expert-selection");
  const layerSelect = el<HTMLSelectElement>("expert-layer");
  const modeSelect = el<HTMLSelectElement>("expert-mode");
  const pollingToggle = el<HTMLInputElement>("expert-polling");

  let snapshot: SnapshotShape | undefined;
  let lastBoot: string | number | undefined;
  const seenRoutes = new Set<string>();
  const frequency = new Map<string, number>(); // `${row}:${expert}` -> count
  let maxFrequency = 1;

  function draw(): void {
    const layers = snapshot?.layers ?? [];
    const experts = snapshot?.expertsPerLayer ?? 0;
    const w = canvas.width;
    const h = canvas.height;
    drawing.clearRect(0, 0, w, h);
    if (!snapshot || layers.length === 0 || experts === 0) {
      drawing.fillStyle = "#8fa1ad";
      drawing.font = "14px system-ui";
      drawing.fillText(
        snapshot?.quality === "unsupported"
          ? "Telemetry unsupported by this engine (see Capabilities)."
          : "No expert-map snapshot yet.",
        12, 24,
      );
      return;
    }
    const cellW = w / experts;
    const cellH = h / layers.length;
    const mode = modeSelect.value;
    const selectedRow = layerSelect.value === "" ? undefined : Number(layerSelect.value);
    for (let row = 0; row < layers.length; row++) {
      const states = snapshot.states?.[row] ?? "";
      for (let expert = 0; expert < experts; expert++) {
        let color: string;
        if (mode === "frequency") {
          const count = frequency.get(`${row}:${expert}`) ?? 0;
          const t = Math.min(1, count / maxFrequency);
          color = count === 0 ? "#232a30" : `rgba(79,157,222,${0.25 + 0.75 * t})`;
        } else {
          const digit = states[expert] ?? "0";
          color = STATE_COLORS[Number(digit)] ?? STATE_COLORS[0];
        }
        drawing.fillStyle = color;
        const dimmed = selectedRow !== undefined && selectedRow !== row;
        drawing.globalAlpha = dimmed ? 0.25 : 1;
        drawing.fillRect(expert * cellW + 0.5, row * cellH + 0.5, Math.max(1, cellW - 1), Math.max(1, cellH - 1));
      }
    }
    drawing.globalAlpha = 1;
  }

  function refreshLayerOptions(): void {
    const layers = snapshot?.layers ?? [];
    const current = layerSelect.value;
    layerSelect.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "all";
    layerSelect.append(all);
    layers.forEach((layer, row) => {
      const opt = document.createElement("option");
      opt.value = String(row);
      opt.textContent = `row ${row} (layer ${layer})`;
      layerSelect.append(opt);
    });
    layerSelect.value = [...layerSelect.options].some((o) => o.value === current) ? current : "";
  }

  async function poll(): Promise<void> {
    try {
      const snap = (await api.latestTelemetry()) as SnapshotShape;
      snapshot = snap;
      if (snap.boot !== undefined && lastBoot !== undefined && snap.boot !== lastBoot) {
        seenRoutes.clear();
        frequency.clear();
        maxFrequency = 1;
        state.events.emit("telemetry.gapDetected", { reason: "boot-changed", boot: snap.boot });
      }
      if (snap.boot !== undefined) lastBoot = snap.boot;
      let newRoutes = 0;
      for (const route of snap.routes ?? []) {
        const key = `${String(snap.boot ?? "")}:${route.seq}`;
        if (seenRoutes.has(key)) continue;
        seenRoutes.add(key);
        newRoutes++;
        for (const pick of route.picks ?? []) {
          const k = `${pick.layerRow}:${pick.expert}`;
          const next = (frequency.get(k) ?? 0) + 1;
          frequency.set(k, next);
          if (next > maxFrequency) maxFrequency = next;
        }
      }
      if (newRoutes > 0) state.events.emit("telemetry.received", { routeSeq: snap.routeSeq });
      refreshLayerOptions();
      draw();
      const sim = snap.simulated ? " · SIMULATED" : "";
      metaEl.textContent =
        `engine=${snap.engine ?? "?"} model=${snap.model ?? "?"} schema=${snap.schemaVersion ?? "?"} ` +
        `boot=${String(snap.boot ?? "?")} route_seq=${snap.routeSeq ?? 0} busy=${String(snap.busy ?? "?")} ` +
        `stale=${String(snap.stale ?? false)} tokens_shown=${String(snap.tokensShown ?? false)}${sim}` +
        (snap.quality === "unsupported" ? " · quality: unsupported" : "");
    } catch (err) {
      metaEl.textContent = `telemetry poll failed: ${(err as Error).message}`;
    }
  }

  canvas.addEventListener("click", (e) => {
    const layers = snapshot?.layers ?? [];
    const experts = snapshot?.expertsPerLayer ?? 0;
    if (layers.length === 0 || experts === 0) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const row = Math.min(layers.length - 1, Math.floor((y / canvas.height) * layers.length));
    const expert = Math.min(experts - 1, Math.floor((x / canvas.width) * experts));
    const count = frequency.get(`${row}:${expert}`) ?? 0;
    selectionEl.textContent =
      `Layer row ${row} (model layer ${layers[row]}), expert ${expert}: ${count} observed pick(s) this session. ` +
      `Association only — not a semantic identity or contribution share.`;
    layerSelect.value = String(row);
    draw();
    state.select({ layerId: layers[row], expertId: expert });
  });

  layerSelect.addEventListener("change", () => {
    draw();
    if (layerSelect.value !== "") {
      const row = Number(layerSelect.value);
      state.select({ layerId: snapshot?.layers?.[row] });
    }
  });
  modeSelect.addEventListener("change", draw);

  // Tabs: companion (own canvas) vs stock upstream page via iframe.
  const tabCompanion = el<HTMLButtonElement>("tab-companion");
  const tabStock = el<HTMLButtonElement>("tab-stock");
  const companionView = el("expert-companion");
  const stockView = el("expert-stock");
  function activateStock(): void {
    tabStock.classList.add("active");
    tabCompanion.classList.remove("active");
    companionView.hidden = true;
    stockView.hidden = false;
    const frame = el<HTMLIFrameElement>("stock-frame");
    if (!frame.src) frame.src = "/expert-map";
  }
  function activateCompanion(): void {
    tabCompanion.classList.add("active");
    tabStock.classList.remove("active");
    companionView.hidden = false;
    stockView.hidden = true;
    void poll();
  }
  tabStock.addEventListener("click", activateStock);
  tabCompanion.addEventListener("click", activateCompanion);

  void poll();
  setInterval(() => {
    if (pollingToggle.checked && !companionView.hidden) void poll();
  }, 1000);
}
