/**
 * Engine-adapter contracts (Startup §9).
 *
 * Core rule: the UI must never assume every engine supports every parameter
 * or telemetry field. Every capability is explicit:
 *   supported | unsupported | unknown   (+ scope where relevant)
 * "Requested", "acknowledged" and "verified effective" settings are kept
 * separate. A successful HTTP response never proves a parameter took effect
 * (some servers silently ignore unknown fields).
 */

export type CapabilityState = "supported" | "unsupported" | "unknown";

export type CapabilityScope =
  | "per-request"
  | "server-global"
  | "launch-time"
  | "read-only";

export interface Capability {
  state: CapabilityState;
  scope?: CapabilityScope;
  /** e.g. "source-verified @ upstream f9173c8; runtime not yet verified" */
  note?: string;
}

/** SmallTide server flavours we profile against verified upstream source. */
export type EngineProfile = "inkling2" | "qwen4" | "glm5" | "unknown" | "mock";

export interface EngineIdentity {
  /** "smalltide" for the real upstream, "mock" for the simulated adapter. */
  kind: "smalltide" | "mock";
  profile: EngineProfile;
  /** Served model id from /v1/models or /health, when known. */
  servedModel?: string;
  baseUrl?: string;
  /** Upstream revision this profile was verified against (source), if any. */
  verifiedAgainst?: string;
  simulated?: boolean;
}

export interface ModelInfo {
  id: string;
  object?: string;
  ownedBy?: string;
}

export interface EngineCapabilities {
  profile: EngineProfile;
  /** Keyed by capability id, e.g. "chat.streaming", "param.seed". */
  capabilities: Record<string, Capability>;
  /** Source-verified server defaults (only where upstream source proves them). */
  defaults: Partial<GenerationSettings>;
  simulated?: boolean;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | string;
  content: string;
  /**
   * Assistant reasoning carried over from a previous turn, if the client
   * chooses to send it back. Never treated as hidden-state evidence.
   */
  reasoningContent?: string;
}

export interface GenerationSettings {
  temperature?: number;
  thinkingTemperature?: number;
  topP?: number;
  topK?: number;
  seed?: number;
  maxTokens?: number;
  repetitionPenalty?: number;
  cachePrompt?: boolean;
  stop?: string[];
}

export interface GenerationRequest {
  messages: ChatMessage[];
  settings: GenerationSettings;
  model?: string;
}

export interface GenerationUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  [key: string]: unknown;
}

export type GenerationEvent =
  | { type: "content"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "done"; finishReason?: string | null; usage?: GenerationUsage }
  | { type: "error"; message: string };
