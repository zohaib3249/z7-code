import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Computer } from "./computer.ts";
import type { Controls } from "./programs.ts";
import type { Use } from "./use.ts";

/** Anybody may look. Only the user decides what agents wait for, and what happens to the programs of this computer. */
export function registerComputerMethods(registry: MethodRegistry, computer: Computer, programs?: Controls, use?: Use): void {
  registry.register("computer.get", () => computer.view());
  registry.register(
    "computer.startAnyway",
    () => {
      computer.goOnWithShortMemory();
      return {};
    },
    { pageOnly: true },
  );
  registry.register("computer.lid", async (p) => (await computer.setLid(fields(p).on === true), {}), { pageOnly: true, hereOnly: true });
  const PAGE = { pageOnly: true };
  if (use) registry.register("computer.use", () => use.view(), PAGE);
  if (!programs) return;
  registry.register("mac.running", () => programs.view(), PAGE);
  registry.register("mac.apps", () => programs.apps(), PAGE);
  registry.register("mac.end", (p) => programs.end(textOf(fields(p).id, 2000), fields(p).force === true), PAGE);
  registry.register("mac.open", (p) => programs.open(textOf(fields(p).path, 2000)), PAGE);
  registry.register("mac.volume", async (p) => (await programs.setVolume(fields(p).level as number, fields(p).muted === true), {}), PAGE);
  registry.register("mac.rest", async (p) => {
    const { what } = fields(p);
    if (what !== "display" && what !== "sleep") throw new AppError("bad_request", "Pick the display or sleep.");
    await programs.rest(what);
    return {};
  }, PAGE);
}
