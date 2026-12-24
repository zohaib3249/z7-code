import { plainError } from "./errors.ts";

export interface ActionState {
  phase: "ready" | "busy" | "done";
  /** Why the last try failed; for the user. */
  error: string | null;
}

/** Something a button does once: a second press while it runs, or after it worked, does nothing. After a failure it can be tried again. `again` = also after it worked. */
export class Action {
  private state: ActionState = { phase: "ready", error: null };
  private readonly listeners = new Set<() => void>();
  private readonly after: ActionState["phase"];

  constructor({ again = false } = {}) {
    this.after = again ? "ready" : "done";
  }

  getState = (): ActionState => this.state;

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async run(work: () => Promise<unknown>): Promise<void> {
    if (this.state.phase !== "ready") return;
    this.set({ phase: "busy", error: null });
    try {
      await work();
      this.set({ phase: this.after, error: null });
    } catch (err) {
      this.set({ phase: "ready", error: plainError(err) });
    }
  }

  private set(state: ActionState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }
}
