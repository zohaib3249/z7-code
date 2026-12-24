import { EventEmitter } from "node:events";
import type { ChangedWhat } from "../../../shared/protocol.ts";

/** Tells every open page that something outside the chats changed; the page then asks for it again. */
export class Changes {
  private readonly bus = new EventEmitter<{ changed: [ChangedWhat] }>().setMaxListeners(0);

  tell(what: ChangedWhat): void {
    this.bus.emit("changed", what);
  }

  listen(fn: (what: ChangedWhat) => void): () => void {
    this.bus.on("changed", fn);
    return () => this.bus.off("changed", fn);
  }
}
