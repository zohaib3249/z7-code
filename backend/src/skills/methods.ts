import { AppError } from "../lib/errors.ts";
import { readOnce } from "../lib/once.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Agents } from "./agents.ts";
import type { AgentDrafts } from "./draft.ts";
import type { AgentRef, SkillPlace } from "./types.ts";

const PLACES: readonly SkillPlace[] = ["builtin", "plugin", "computer", "team", "teamRepo", "repo"];
export const reload = () => new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");

export const fields = (params: unknown) => (params ?? {}) as Record<string, unknown>;
export function projectOf(value: unknown): string | null {
  if (value !== null && (typeof value !== "string" || value === "")) throw reload();
  return value;
}
export function placeOf(value: unknown): SkillPlace {
  if (!PLACES.includes(value as SkillPlace)) throw reload();
  return value as SkillPlace;
}
export function textOf(value: unknown, max = 500): string {
  if (typeof value !== "string" || value.length > max) throw reload();
  return value;
}
const refOf = (value: unknown): AgentRef => ({ place: placeOf(fields(value).place), name: textOf(fields(value).name) });

export function registerAgentMethods(registry: MethodRegistry, agents: Agents, drafts: AgentDrafts): void {
  registry.register("agents.write", (params) => {
    const { commandId, projectId, asked } = fields(params);
    const { place, text, before, change } = fields(asked);
    if (place === "builtin") throw reload();
    const old = before === undefined ? null : drafts.jobResult(textOf(before));
    return drafts.start(textOf(commandId), projectOf(projectId), { text: textOf(text, 5_000), place: placeOf(place) as "repo", ...(old === null ? {} : { before: old, change: textOf(change, 5_000) }) });
  });
  registry.register("agents.written", (params) => ({ job: drafts.last(projectOf(fields(params).projectId)) }));
  registry.register("agents.list", (params) => readOnce(() => agents.list(projectOf(fields(params).projectId))));
  registry.register("agents.get", (params) => readOnce(() => agents.get(projectOf(fields(params).projectId), refOf(fields(params).agent))));
  registry.register("agents.save", (params) => {
    const { projectId, agent, fields: given, version } = fields(params);
    return agents.save(projectOf(projectId), refOf(agent), given, version === null ? null : textOf(version));
  });
  registry.register("agents.remove", (params) => {
    const { projectId, agent, version } = fields(params);
    return agents.remove(projectOf(projectId), refOf(agent), textOf(version));
  });
}
