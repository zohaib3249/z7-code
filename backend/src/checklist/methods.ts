import type { ChecklistChange } from "../../../shared/checklist.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Checklist } from "./checklist.ts";

export function registerChecklistMethods(registry: MethodRegistry, checklist: Checklist): void {
  const id = (p: unknown) => textOf(fields(p).threadId, 200);
  registry.register("checklist.get", (p) => checklist.view(id(p)));
  registry.register("checklist.counts", () => ({ chats: checklist.counts() }));
  registry.register("checklist.change", (p) => checklist.change(id(p), fields(fields(p).change) as unknown as ChecklistChange));
  registry.register("checklist.goOn", async (p) => {
    await checklist.goOn(id(p));
    return {};
  });
  // What stands there is the user's word.
  registry.onlyPage("checklist.change", "checklist.goOn");
}
