/** Shared workspace events (Startup §14). Panels never manipulate each
 *  other's DOM; they subscribe to typed events / shared selection state. */

export type WorkspaceEventName =
  | "chat.updated"
  | "run.started"
  | "run.completed"
  | "run.selected"
  | "comparison.selected"
  | "telemetry.received"
  | "telemetry.gapDetected"
  | "expert.selected"
  | "layer.selected"
  | "token.selected"
  | "timeline.positionChanged"
  | "capabilities.updated"
  | "connection.changed";

export interface WorkspaceEvent {
  name: WorkspaceEventName;
  payload?: unknown;
}

export type WorkspaceEventHandler = (event: WorkspaceEvent) => void;

/** Minimal in-process emitter; deliberately not a plugin framework. */
export class WorkspaceEvents {
  #handlers = new Map<WorkspaceEventName, Set<WorkspaceEventHandler>>();

  on(name: WorkspaceEventName, handler: WorkspaceEventHandler): () => void {
    let set = this.#handlers.get(name);
    if (!set) {
      set = new Set();
      this.#handlers.set(name, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  emit(name: WorkspaceEventName, payload?: unknown): void {
    const set = this.#handlers.get(name);
    if (!set) return;
    const event: WorkspaceEvent = { name, payload };
    for (const handler of [...set]) {
      try {
        handler(event);
      } catch {
        // A broken listener must never break event producers.
      }
    }
  }
}
