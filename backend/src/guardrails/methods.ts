import { fields, projectOf, reload, textOf } from "../skills/methods.ts";
import { readOnce } from "../lib/once.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Guard } from "./guard.ts";
import type { GuardLevel } from "./types.ts";

export function registerGuardMethods(registry: MethodRegistry, guard: Guard): void {
  registry.register("guardrails.list", (params) => readOnce(() => guard.list(projectOf(fields(params).projectId))));
  registry.register("guardrails.save", (params) => {
    const { projectId, id, level, rule, sure } = fields(params);
    if (level !== "never" && level !== "ask") throw reload();
    return guard.save(projectOf(projectId), id === null ? null : textOf(id, 1000), level satisfies GuardLevel, textOf(rule, 5000), sure === true);
  });
  registry.register("guardrails.remove", (params) => {
    guard.remove(projectOf(fields(params).projectId), textOf(fields(params).id, 1000));
    return {};
  });
  registry.register("guardrails.test", (params) => {
    const { projectId, action, agent } = fields(params);
    return readOnce(() => guard.test(projectOf(projectId), textOf(action, 20_000), agent == null ? null : textOf(agent, 200)));
  });
  registry.register("guardrails.stopped", () => ({ stopped: guard.lastWeek() }));
}
