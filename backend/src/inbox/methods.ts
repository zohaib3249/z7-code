import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Decisions } from "./decisions.ts";

const RELOAD = "The page sent something the server could not read. Reload the page and try again.";

export function registerDecisionMethods(registry: MethodRegistry, decisions: Decisions, automationsOn: () => number): void {
  const text = (value: unknown): string => {
    if (typeof value !== "string" || value === "" || value.length > 200) throw new AppError("bad_request", RELOAD);
    return value;
  };
  registry.register("team.counts", () => ({ automations: automationsOn() }));
  registry.register("decision.list", () => ({ open: decisions.listOpen() }));
  registry.register("decision.get", (params) => decisions.row(text((params as { id?: unknown } | null)?.id)));
  registry.register("decision.answer", async (params) => {
    const { id, answer, commandId } = (params ?? {}) as Record<string, unknown>;
    await decisions.answer(text(id), answer, text(commandId));
    return decisions.row(text(id));
  });
}
