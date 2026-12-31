import { EventEmitter } from "node:events";
import type { ChangedWhat } from "../../../shared/protocol.ts";

/** Told many times in a row while agents work, and each time every page asks for the whole list again. */
const JOINED: ReadonlySet<ChangedWhat> = new Set(["helpers"]);
export const JOIN_MS = 400;

/** Tells every open page that something outside the chats changed; the page then asks for it again. */
export class Changes {
  private readonly bus = new EventEmitter<{ changed: [ChangedWhat, readonly string[] | undefined] }>().setMaxListeners(0);
  /** Told a moment ago → it changed again since. */
  private readonly lately = new Map<ChangedWhat, boolean>();

  /** `chats` = only what is shown of these is different now; left out = anything may be. */
  tell(what: ChangedWhat, chats?: readonly string[]): void {
    if (this.lately.has(what)) return void this.lately.set(what, true);
    if (JOINED.has(what)) {
      this.lately.set(what, false);
      setTimeout(() => {
        const again = this.lately.get(what);
        this.lately.delete(what);
        if (again) this.tell(what);
      }, JOIN_MS).unref();
    }
    this.bus.emit("changed", what, chats);
  }

  listen(fn: (what: ChangedWhat, chats?: readonly string[]) => void): () => void {
    this.bus.on("changed", fn);
    return () => this.bus.off("changed", fn);
  }
}
