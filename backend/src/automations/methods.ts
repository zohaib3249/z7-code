import type { RepoName } from "../../../shared/work.ts";
import type { Feed } from "../inbox/feed.ts";
import type { FeedMark } from "../inbox/types.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { Job } from "../jobs/types.ts";
import { AppError } from "../lib/errors.ts";
import type { Agents } from "../skills/agents.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Engine } from "./engine.ts";
import { checkReady, fromSentence, readFields } from "./fields.ts";
import type { RepoNotes } from "./notes.ts";
import type { Reviews } from "./reviews.ts";
import type { AutomationStore } from "./store.ts";
import type { AutomationDraft, CodePlace } from "./types.ts";
import type { AutomationPages } from "./view.ts";
import type { Watcher } from "./watcher.ts";

const STALE_MS = 2 * 60_000;

export interface AutomationParts {
  store: AutomationStore;
  feed: Feed;
  engine: Engine;
  pages: AutomationPages;
  reviews: Reviews;
  watcher: Watcher;
  notes: RepoNotes;
  jobs: Jobs;
  agents: Agents;
  /** Every repo of the user. */
  repos: () => RepoName[];
  /** The repo and branch a chat works on. Null = not on GitHub, or no branch yet. */
  placeOf: (threadId: string) => Promise<{ repo: RepoName; branch: string } | null>;
}

const idOf = (v: unknown) => {
  const id = textOf(v, 200);
  // It becomes part of longer keys.
  if (!/^[\w-]+$/.test(id)) throw reload();
  return id;
};

const keyOf = (params: unknown) => textOf(fields(params).key, 500);
const shaOf = (params: unknown) => textOf(fields(params).headSha, 100);
const idsOf = (v: unknown): string[] => {
  if (!Array.isArray(v) || v.length > 200) throw reload();
  return v.map(idOf);
};
function codePlaceOf(v: unknown): CodePlace {
  const end = (x: unknown) => {
    const { side, line } = fields(x);
    if ((side !== "old" && side !== "now") || !Number.isInteger(line) || (line as number) < 1) throw reload();
    return { side, line: line as number } as const;
  };
  const { from } = fields(v);
  return { ...end(v), from: from === null ? null : end(from) };
}

export function registerAutomationMethods(registry: MethodRegistry, p: AutomationParts): void {
  const agents = () => p.agents.list(null).agents.filter((a) => a.used);
  registry.register("automations.list", () => p.pages.automations());
  const lookWhenOld = () => {
    if (!p.watcher.reading && (p.watcher.readAt === null || Date.now() - Date.parse(p.watcher.readAt) > STALE_MS)) void p.engine.look().catch((err: unknown) => console.error("could not look at GitHub and Jira", err));
  };
  registry.register("reviews.about", (params) => p.reviews.about(textOf(fields(params).key, 500)));
  registry.register("reviews.start", (params) => p.reviews.start(textOf(fields(params).pull, 1_000), idOf(fields(params).commandId)));
  registry.register("reviews.stop", (params) => {
    p.reviews.stop(textOf(fields(params).key, 500));
    return {};
  });
  registry.register("reviews.changes", (params) => p.reviews.changes(keyOf(params)));
  registry.register("reviews.file", (params) => p.reviews.file(keyOf(params), shaOf(params), textOf(fields(params).path, 2_000), fields(params).whole === true));
  registry.register("reviews.notes", (params) => p.reviews.notes(keyOf(params), shaOf(params), fields(params).id === null ? null : textOf(fields(params).id)));
  registry.register("reviews.remarks", (params) => p.reviews.remarks(keyOf(params)));
  registry.register("reviews.write", async (params) => {
    const { id, path, place, text } = fields(params);
    await p.reviews.write(keyOf(params), shaOf(params), { id: idOf(id), path: textOf(path, 2_000), place: codePlaceOf(place), text: textOf(text, 20_000) });
    return {};
  });
  registry.register("reviews.remove", (params) => {
    p.reviews.remove(keyOf(params), idOf(fields(params).id));
    return {};
  });
  registry.register("reviews.reword", (params) => {
    const { id, commentId, text } = fields(params);
    p.reviews.reword(textOf(id), idOf(commentId), textOf(text, 20_000));
    return {};
  });
  registry.register("reviews.reply", async (params) => {
    const { to, text, commandId } = fields(params);
    await p.reviews.reply(keyOf(params), textOf(to), textOf(text, 60_000), idOf(commandId));
    return {};
  });
  registry.register("reviews.send", async (params) => {
    const { choice, text, draftIds, commandId } = fields(params);
    if (choice !== "approve" && choice !== "changes" && choice !== "comment") throw reload();
    await p.reviews.send(keyOf(params), { choice, text: textOf(text, 60_000), draftIds: idsOf(draftIds), headSha: shaOf(params) }, idOf(commandId));
    return {};
  });
  registry.register("reviews.sendOne", async (params) => {
    await p.reviews.sendOne(keyOf(params), idOf(fields(params).id), shaOf(params), idOf(fields(params).commandId));
    return {};
  });
  registry.register("reviews.open", (params) => p.reviews.open(keyOf(params)));
  registry.register("reviews.fix", (params) => {
    const { id, commentIds, draftIds, lines, wish, commandId } = fields(params);
    const at = lines === null ? null : { path: textOf(fields(lines).path, 2_000), place: codePlaceOf(fields(lines).place) };
    return p.reviews.fix(keyOf(params), { id: id === null ? null : textOf(id), commentIds: idsOf(commentIds), draftIds: idsOf(draftIds), lines: at, headSha: shaOf(params), wish: textOf(wish, 20_000) }, idOf(commandId));
  });
  registry.register("reviews.fixed", async (params) => ({ fix: await p.reviews.fixed(textOf(fields(params).id)) }));
  registry.onlyPage("reviews.start", "reviews.stop", "reviews.fix", "reviews.write", "reviews.remove", "reviews.reword", "reviews.reply", "reviews.send", "reviews.sendOne", "reviews.open");
  registry.register("automations.connected", () => {
    lookWhenOld();
    return p.pages.connected();
  });
  registry.register("automations.refresh", async () => {
    p.reviews.lookAgain();
    await p.engine.look();
    return p.pages.connected(true);
  });
  registry.register("inbox.feed", () => {
    lookWhenOld();
    return p.feed.view();
  });
  registry.register("inbox.about", (params) => ({ events: p.feed.about(textOf(fields(params).key, 500)) }));
  registry.register("inbox.mark", (params) => {
    const { keys, how } = fields(params);
    if (!Array.isArray(keys) || keys.length > 500 || !["seen", "unseen", "archive", "back"].includes(how as string)) throw reload();
    p.feed.mark(keys.map((k) => textOf(k, 500)), how as FeedMark);
    return {};
  });
  registry.register("automations.needs", () => p.pages.needs());
  registry.register("automations.watched", (params) => ({ view: p.pages.watched(textOf(fields(params).key, 500)) }));
  registry.register("automations.today", () => p.pages.today());
  registry.register("automations.began", () => p.pages.began());
  registry.register("automations.turn", (params) => {
    const { id, on } = fields(params);
    if (typeof on !== "boolean") throw reload();
    p.engine.turn(idOf(id), on);
    return p.pages.automations();
  });
  registry.register("automations.save", (params) => {
    const { id: known, commandId, fields: given } = fields(params);
    // The same click again is the same new one.
    const id = known ?? (p.store.automation(idOf(commandId)) ? commandId : null);
    const names = [...agents().map((a) => a.name), "coder", "planner", "reviewer", "rule-writer"];
    const before = id === null ? null : p.store.automation(idOf(id));
    if (id !== null && !before) throw new AppError("not_found", "This automation was deleted. Reload the page.");
    const read = readFields(given, before?.fields.agent ? [...names, before.fields.agent] : names);
    // When a built-in one starts, and who does it, belongs to what it is.
    const next = before && !before.own ? { ...before.fields, what: read.what, repo: read.repo, stop: read.stop } : read;
    checkReady(next);
    const saved = before?.id ?? idOf(commandId);
    p.store.save(saved, before?.own ?? true, next);
    if (before?.on && next.trigger.kind === "time") p.engine.turn(saved, true);
    p.engine.told();
    return { ...p.pages.automations(), saved };
  });
  registry.register("automations.remove", (params) => {
    p.engine.remove(idOf(fields(params).id));
    return p.pages.automations();
  });
  registry.register("automations.run", (params) => p.engine.runNow(idOf(fields(params).id), idOf(fields(params).commandId)));
  registry.register("automations.stop", (params) => {
    p.engine.stopRun(idOf(fields(params).id));
    return {};
  });
  registry.register("automations.reply", (params) => {
    p.engine.draftFor(textOf(fields(params).key, 500), idOf(fields(params).commandId));
    return {};
  });
  registry.register("automations.write", (params) => {
    const text = textOf(fields(params).text, 2_000).trim();
    if (text === "") throw new AppError("bad_request", "Say what should happen, and when.");
    const running = p.jobs.list("automation", null).findLast((j) => j.status === "running");
    if (running) return running as Job<{ text: string }, AutomationDraft>;
    const job = p.jobs.start<{ text: string }, AutomationDraft>({ commandId: idOf(fields(params).commandId), kind: "automation", projectId: null, asked: { text }, costs: "new automation", work: (ask) => fromSentence(ask, text, { agents: agents().map((a) => ({ name: a.name, description: a.description })), repos: p.repos() }) });
    for (const old of p.jobs.list("automation", null)) if (old.id !== job.id) p.jobs.forget(old.id);
    return job as Job<{ text: string }, AutomationDraft>;
  });
  registry.register("automations.written", () => ({ job: (p.jobs.list("automation", null).at(-1) as Job<{ text: string }, AutomationDraft> | undefined) ?? null }));
  registry.register("notes.list", async (params) => {
    const at = await p.placeOf(textOf(fields(params).threadId));
    return { notes: at ? p.notes.of(at.repo, at.branch) : [] };
  });
  registry.register("notes.save", async (params) => {
    const { threadId, id, text } = fields(params);
    const at = await p.placeOf(textOf(threadId));
    if (!at) throw new AppError("conflict", "This chat has no branch on GitHub yet, so a note would belong to nothing.");
    return p.notes.add(idOf(id), at.repo, at.branch, textOf(threadId), textOf(text, 5_000));
  });
  registry.register("notes.remove", (params) => {
    p.notes.remove(idOf(fields(params).id));
    return {};
  });
}
