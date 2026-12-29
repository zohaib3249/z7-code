import type { DatabaseSync } from "node:sqlite";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { Team } from "../team.ts";
import type { Work } from "../workspace/work.ts";
import { Kept } from "../auto/kept.ts";
import { AppError } from "../lib/errors.ts";
import type { RepoName } from "../../../shared/work.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { ChatPull } from "../pull/chatPull.ts";
import { fileOfChat } from "../artifacts/repoFile.ts";
import { registerTicketMethods } from "../jira/ticketMethods.ts";
import { registerPullMethods } from "../pull/methods.ts";
import { PullDrafts } from "./drafts.ts";
import { Engine, type Hands } from "./engine.ts";
import { Feed } from "../inbox/feed.ts";
import { registerAutomationMethods } from "./methods.ts";
import { Reviews } from "./reviews.ts";
import { AutomationStore } from "./store.ts";
import { AutomationPages } from "./view.ts";
import { type Offline, Watcher } from "./watcher.ts";

export interface Automations {
  engine: Engine;
  watcher: Watcher;
  store: AutomationStore;
  pages: AutomationPages;
  pull: ChatPull;
  reviews: Reviews;
  register(registry: MethodRegistry): void;
  start(): void;
  stop(): void;
}

/** Work that agents start without the user, and what it needs to know. Nothing runs before `start`. */
export function createAutomations({ db, chats, bus, team, work, runs, hands, held, stopped, offline }: { db: DatabaseSync; chats: ChatStore; bus: ChatBus; team: Team; work: Work; runs: Pick<RunManager, "alone" | "dispatch">; hands?: Partial<Hands>; held?: (repo: RepoName, branch: string) => boolean; stopped?: () => boolean; offline?: Offline }): Automations {
  const { changes, decisions, jira, jobs, agents, rules, ruleWriter, settings, guard, notes, artifacts } = team;
  const { pulls, github } = work;
  const store = new AutomationStore(db);
  const watcher = new Watcher({ store, github, pulls, jira, decisions, changes, offline });
  const isMe = (host: string, login: string) => github.accounts().some((a) => a.host === host && a.login.toLowerCase() === login.toLowerCase());
  const arms: Hands = {
    startIn: (repo, chat) => work.chats.startIn(repo, chat),
    openIn: (repo, at) => work.chats.openIn(repo, at),
    say: (threadId, text, commandId) => runs.dispatch({ commandId, threadId, text, source: "pr_watch" }),
    push: (threadId) => work.branches.push(threadId),
    commit: async (threadId, message) => {
      const r = await work.commits.commit(threadId, message, { all: true, head: (await work.commits.state(threadId)).head });
      if (r.state === "who") throw new AppError("conflict", "Git doesn’t know your name yet. Commit once under Code in the chat; it asks you there.");
      if (r.state === "refused") throw new AppError("conflict", `The changes could not be committed, because a check of the repo failed:\n${r.words}`);
    },
    here: async () => (await work.repos.list()).local.flatMap((l) => (l.github && !l.missing && !l.coming ? [{ projectId: l.projectId, repo: l.github }] : [])),
    refresh: (projectId) => work.branches.refresh(projectId),
    ...hands,
  };
  const kept = new Kept(db);
  const engine = new Engine({ keeps: (threadId) => kept.of(threadId) !== null, store, chats, bus, changes, decisions, agents, rules, ruleWriter, jobs, settings, jira, pulls, hands: arms, watcher, notes, artifacts, isMe, held, stopped, touches: (about, files) => team.touches(about, files) });
  const reviews = new Reviews({ store, chats, drafts: new PullDrafts(db, changes), pulls, decisions, engine, hands: arms, changes, isMe });
  const feed = new Feed({ db, store, decisions, reviews, jira, watcher, changes });
  const pages = new AutomationPages({ feed, db, store, decisions, github, jira, tickets: team.tickets, reviews, hands: arms, watcher });
  const pull = new ChatPull({ store: chats, bus, team, work, runs, isAbout: (threadId, key) => store.isAbout(threadId, key), look: () => void engine.look().catch((err: unknown) => console.error("could not look at GitHub and Jira", err)) });
  team.tickets.onLinked = (threadId, key) => {
    const thread = chats.getThread(threadId);
    if (thread) void engine.worksIn(key, thread.projectId).catch((err: unknown) => console.error("could not remember the repo of a ticket", err));
  };
  team.tickets.onWrote = (key) => watcher.ticketNow(key);
  watcher.onPull = (p) => pull.noticed(p);
  return {
    engine,
    watcher,
    store,
    pages,
    pull,
    reviews,
    register: (registry) => {
      registerPullMethods(registry, pull);
      registerTicketMethods(registry, { jira, tickets: team.tickets, repoFor: (t) => engine.repoFor(t), fileOf: (id, path) => fileOfChat(work.files, [id, ...chats.partsOf(id)], path), hasChat: (id) => chats.getThread(id) !== null });
      registerAutomationMethods(registry, { feed, store, engine, pages, reviews, watcher, notes, jobs, agents, repos: () => github.repos().map(({ host, owner, name }) => ({ host, owner, name })), placeOf: team.placeOf });
    },
    start: () => engine.start(),
    stop: () => {
      pull.close();
      engine.stop();
    },
  };
}
