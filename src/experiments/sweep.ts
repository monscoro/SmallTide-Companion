/**
 * Sweep range builder (pure): turns min/max/step into the explicit value
 * list the sweep controller executes. Kept separate from the UI so the
 * "0.1, 0.3, 0.5, …" arithmetic (including float rounding) is unit-tested.
 */

export interface SweepRange {
  min: number;
  max: number;
  step: number;
  /** Round values to integers (top_k, reasoning_budget, …). */
  integer?: boolean;
}

export type SweepBuildResult =
  | { ok: true; values: number[] }
  | { ok: false; error: string };

export const MAX_SWEEP_VALUES = 50;

export function buildSweepValues(range: SweepRange): SweepBuildResult {
  const { min, max, step } = range;
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step)) {
    return { ok: false, error: "Min, max and step must all be numbers." };
  }
  if (step <= 0) return { ok: false, error: "Step must be greater than 0." };
  if (max < min) return { ok: false, error: "Max must be greater than or equal to min." };
  const approxCount = Math.floor((max - min) / step) + 1;
  if (approxCount > MAX_SWEEP_VALUES) {
    return {
      ok: false,
      error: `That range/step makes ${approxCount} values (max ${MAX_SWEEP_VALUES}) — increase the step or narrow the range.`,
    };
  }
  const values: number[] = [];
  for (let i = 0; ; i++) {
    // Round to 6 decimals to kill float dust like 0.30000000000000004.
    let v = Math.round((min + i * step) * 1e6) / 1e6;
    if (v > max) break;
    if (range.integer) v = Math.round(v);
    if (values.length === 0 || v !== values[values.length - 1]) values.push(v);
    if (i > MAX_SWEEP_VALUES + 2) break; // safety net, approxCount already checked
  }
  if (values.length === 0) return { ok: false, error: "Range produces no values." };
  return { ok: true, values };
}

/** Sensible per-parameter builder defaults shown in the UI. */
export const SWEEP_PARAM_DEFAULTS: Record<string, SweepRange> = {
  temperature: { min: 0, max: 1.2, step: 0.3 },
  topP: { min: 0.5, max: 1.0, step: 0.1 },
  topK: { min: 1, max: 100, step: 20, integer: true },
  thinkingTemperature: { min: 0, max: 1.5, step: 0.3 },
  reasoningBudget: { min: 256, max: 4096, step: 1024, integer: true },
};
