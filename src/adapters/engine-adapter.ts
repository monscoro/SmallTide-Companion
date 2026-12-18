/** Engine adapter contract (Startup §9). The UI talks to this interface,
 *  never to engine-specific HTTP details. */

import type {
  EngineCapabilities,
  EngineIdentity,
  GenerationEvent,
  GenerationRequest,
  ModelInfo,
} from "../contracts/engine.js";
import type { TelemetryCursor, TelemetrySnapshot } from "../contracts/telemetry.js";

export interface EngineAdapter {
  getIdentity(): Promise<EngineIdentity>;
  getCapabilities(): Promise<EngineCapabilities>;
  listModels(): Promise<ModelInfo[]>;
  generate(
    request: GenerationRequest,
    signal?: AbortSignal,
  ): AsyncIterable<GenerationEvent>;
  getTelemetry?(cursor?: TelemetryCursor): Promise<TelemetrySnapshot>;
  getRuntimeState?(): Promise<Record<string, unknown>>;
}

/** Thrown when an adapter/engine does not support an operation (404 etc.). */
export class UnsupportedCapabilityError extends Error {
  readonly capability: string;
  constructor(capability: string, message?: string) {
    super(message ?? `Unsupported capability: ${capability}`);
    this.name = "UnsupportedCapabilityError";
    this.capability = capability;
  }
}
