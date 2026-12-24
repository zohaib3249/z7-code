import type { Changes } from "../lib/changes.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { TerminalSetup } from "./setup.ts";

function wantOf(params: unknown): { want: string[]; update: boolean } {
  const { want, update } = fields(params);
  if (!Array.isArray(want) || want.length > 50 || want.some((w) => typeof w !== "string")) throw reload();
  return { want: want as string[], update: update === true };
}

export function registerTerminalMethods(registry: MethodRegistry, terminal: TerminalSetup, changes: Changes): void {
  registry.register("terminal.view", () => terminal.view());
  registry.register("terminal.plan", (params) => {
    const { want, update } = wantOf(params);
    return terminal.plan(want, update);
  });
  // What runs in the user's terminal from then on: only from the page, never by an agent.
  registry.register(
    "terminal.apply",
    async (params) => {
      const { want, update } = wantOf(params);
      await terminal.apply(want, update, textOf(fields(params).version));
      changes.tell("rules");
      return terminal.view();
    },
    { pageOnly: true },
  );
}
