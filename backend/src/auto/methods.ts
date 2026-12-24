import type { AutoStop } from "../../../shared/auto.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Auto } from "./auto.ts";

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
  registry.onlyPage("auto.stopFor", "auto.pause", "auto.goOn");
}
