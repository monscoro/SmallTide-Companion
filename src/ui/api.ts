/**
 * Browser-side API client for the companion server (same-origin).
 * Streaming uses fetch + ReadableStream so the browser can abort upstream
 * generation via AbortController (propagated by the companion server).
 */

export interface StreamHandlers {
  onEvent: (event: Record<string, unknown>) => void;
  signal?: AbortSignal;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path} responded ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function sendJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} responded ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

export const api = {
  health: () => getJson<Record<string, unknown>>("/api/health"),
  capabilities: () => getJson<Record<string, unknown>>("/api/capabilities"),
  runtime: () => getJson<Record<string, unknown>>("/api/runtime"),
  setUpstream: (upstreamUrl: string) =>
    sendJson<Record<string, unknown>>("/api/config", "POST", { upstreamUrl }),
  latestTelemetry: () => getJson<Record<string, unknown>>("/api/telemetry/latest"),
  listExperiments: () => getJson<Array<Record<string, unknown>>>("/api/experiments"),
  createExperiment: (body: Record<string, unknown>) =>
    sendJson<Record<string, unknown>>("/api/experiments", "POST", body),
  deleteExperiment: (id: string) => sendJson(`/api/experiments/${id}`, "DELETE"),
  getRun: (id: string) => getJson<Record<string, unknown>>(`/api/runs/${id}`),
  deleteRun: (id: string) => sendJson(`/api/runs/${id}`, "DELETE"),
  replayRun: (id: string) => getJson<Record<string, unknown>>(`/api/runs/${id}/replay`),
  compareRuns: (a: string, b: string) =>
    sendJson<Record<string, unknown>>(`/api/runs/${a}/compare`, "POST", { withRunId: b }),
  getJob: (id: string) => getJson<Record<string, unknown>>(`/api/jobs/${id}`),
  cancelJob: (id: string) => sendJson<Record<string, unknown>>(`/api/jobs/${id}/cancel`, "POST", {}),
  baseline: (expId: string) => sendJson<Record<string, unknown>>(`/api/experiments/${expId}/baseline`, "POST", {}),
  repeat: (expId: string, body: Record<string, unknown>) =>
    sendJson<Record<string, unknown>>(`/api/experiments/${expId}/repeat`, "POST", body),
  sweep: (expId: string, body: Record<string, unknown>) =>
    sendJson<Record<string, unknown>>(`/api/experiments/${expId}/sweep`, "POST", body),
  promptVariants: (expId: string, variants: unknown[]) =>
    sendJson<Record<string, unknown>>(`/api/experiments/${expId}/prompt-variants`, "POST", { variants }),
  getPatternSpace: (expId: string) =>
    getJson<Record<string, unknown>>(`/api/experiments/${expId}/pattern-space`),
  fitPatternSpace: (expId: string, components = 3) =>
    sendJson<Record<string, unknown>>(`/api/experiments/${expId}/pattern-space`, "POST", { components }),
  listPresets: () => getJson<Array<Record<string, unknown>>>("/api/presets"),
  createPreset: (name: string, settings: Record<string, unknown>, scope: "generation" | "experiment" = "generation") =>
    sendJson<Record<string, unknown>>("/api/presets", "POST", { name, settings, scope }),
  updatePreset: (id: string, settings: Record<string, unknown>) =>
    sendJson<Record<string, unknown>>(`/api/presets/${id}`, "PUT", { settings }),
  deletePreset: (id: string) => sendJson(`/api/presets/${id}`, "DELETE"),
  getTools: () => getJson<Record<string, unknown>>("/api/tools"),
  executeTool: (tool: string, args: Record<string, unknown>) =>
    sendJson<{ ok: boolean; tool: string; output: string; error?: string }>("/api/tools/execute", "POST", { tool, args }),
};

/** POST a streaming chat request; each upstream event arrives as JSON. */
export async function streamChat(
  body: Record<string, unknown>,
  handlers: StreamHandlers,
): Promise<void> {
  const res = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: handlers.signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`Chat stream responded ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (!payload) return;
    try {
      handlers.onEvent(JSON.parse(payload) as Record<string, unknown>);
    } catch {
      handlers.onEvent({ type: "error", message: `Unparseable companion event: ${payload.slice(0, 120)}` });
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      handleLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  if (buffer.trim()) handleLine(buffer);
}
