import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { HelperDesk } from "./helpers.ts";

/** Talking to an agent and stopping it is for the user alone, so only for the page. */
export function registerHelperMethods(registry: MethodRegistry, desk: HelperDesk): void {
  const id = (v: unknown) => textOf(v, 200);
  const both = (p: unknown) => [id(fields(p).threadId), id(fields(p).helperId)] as const;
  registry.register("helpers.list", (p) => desk.overview(id(fields(p).threadId)));
  registry.register("helpers.get", (p) => desk.view(...both(p)));
  registry.register("helpers.items", (p) => ({ items: desk.items(...both(p)) }));
  registry.register(
    "helpers.tell",
    async (p) => {
      const { text, commandId } = fields(p);
      if (typeof text !== "string") throw reload();
      const [threadId, helperId] = both(p);
      await desk.tell(threadId, id(commandId), helperId, text);
      return {};
    },
    { pageOnly: true },
  );
  registry.register(
    "helpers.stop",
    (p) => {
      desk.stop(...both(p));
      return {};
    },
    { pageOnly: true },
  );
}
