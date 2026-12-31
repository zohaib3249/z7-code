import { type MemoryLevel, type MemoryPriority, PRIORITIES } from "../../../shared/memory.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { threadNotFound } from "../chats/store.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Memory } from "./memory.ts";

const LEVELS: readonly MemoryLevel[] = ["app", "repo", "chat"];
const numberOf = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v)) throw reload();
  return v;
};
function placeOf(level: unknown, owner: unknown): { level: MemoryLevel; owner: string } {
  if (!LEVELS.includes(level as MemoryLevel) || (level === "app") !== (owner === null)) throw reload();
  return { level: level as MemoryLevel, owner: owner === null ? "" : textOf(owner) };
}

export function registerMemoryMethods(registry: MethodRegistry, memory: Memory): void {
  const { store } = memory;
  registry.register("memory.places", () => {
    const { all, app, repos } = memory.counts();
    return { all, app, repos: store.listProjects().filter((p) => p.id !== WITHOUT_REPO).map((p) => ({ projectId: p.id, title: p.title, count: repos.get(p.id) ?? 0 })) };
  });
  registry.register("memory.list", (params) => ({ facts: memory.list(placeOf(fields(params).level, fields(params).owner)) }));
  registry.register("memory.all", (params) => {
    const { at, search, most } = fields(params);
    if (numberOf(most) < 1) throw reload();
    const of = at === null ? null : textOf(at);
    return { at: of, ...memory.all({ at: of === null ? null : of === "app" ? { level: "app", owner: "" } : store.listProjects().some((p) => p.id === of) ? { level: "repo", owner: of } : null, search: typeof search === "string" ? search.slice(0, 200) : "", most: Math.min(numberOf(most), 2_000) }) };
  });
  registry.register("memory.ofChat", (params) => {
    const threadId = textOf(fields(params).threadId);
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const project = thread.projectId === WITHOUT_REPO ? null : store.getProject(thread.projectId);
    return { chat: memory.list({ level: "chat", owner: threadId }), saved: memory.savedIn(threadId), repo: project && { projectId: project.id, title: project.title, count: memory.count({ level: "repo", owner: project.id }) }, app: memory.count({ level: "app", owner: "" }) };
  });
  registry.register("memory.save", (params) => {
    const { id, level, owner, topic, text, priority } = fields(params);
    if (!PRIORITIES.includes(priority as MemoryPriority)) throw reload();
    return { id: memory.save({ ...placeOf(level, owner), topic: textOf(topic, 2_000), text: textOf(text, 20_000), priority: priority as MemoryPriority, by: "user" }, id === null ? null : numberOf(id)) };
  });
  registry.register("memory.remove", (params) => {
    memory.remove(numberOf(fields(params).id));
    return {};
  });
  registry.register("memory.back", (params) => {
    memory.back(numberOf(fields(params).id));
    return {};
  });
}
