import type { AutoStop } from "../../../shared/auto.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Auto } from "./auto.ts";
import type { Switches } from "./switches.ts";

export function registerAutoMethods(registry: MethodRegistry, auto: Auto): void {
  const id = (v: unknown) => textOf(v, 200);
  const nothing = async (work: void | Promise<void>) => {
    await work;
    return {};
  };
  registry.register("auto.get", (p) => auto.view(id(fields(p).threadId)));
  registry.register("auto.stopFor", (p) => nothing(auto.stopFor(id(fields(p).threadId), fields(p).stop as AutoStop)));
  registry.register("auto.pause", (p) => nothing(auto.pause(id(fields(p).threadId))));
  registry.register("auto.goOn", (p) => nothing(auto.goOn(id(fields(p).threadId))));
  registry.register("auto.takeOver", (p) => nothing(auto.takeOver(id(fields(p).threadId))));
  registry.register("auto.handBack", (p) => nothing(auto.handBack(id(fields(p).threadId))));
  registry.onlyPage("auto.stopFor", "auto.pause", "auto.goOn", "auto.takeOver", "auto.handBack");
}

export function registerSwitchMethods(registry: MethodRegistry, switches: Switches): void {
  registry.register("switch.get", (p) => ({ ask: switches.view(textOf(fields(p).threadId, 200)) }));
  registry.register("switch.answer", (p) => {
    const { threadId, id, yes } = fields(p);
    switches.answer(textOf(threadId, 200), textOf(id, 200), yes === true);
    return {};
  });
  registry.onlyPage("switch.answer");
}
