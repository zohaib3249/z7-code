import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import type { ChatEvent, Run, Thread } from "../chats/types.ts";
import { Kept } from "../auto/kept.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { GET_REPO } from "../rules/mapTool.ts";
import type { ToolCall } from "../providers/types.ts";
import type { RepoMap } from "../rules/repoMap.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatFrom } from "../../../shared/work.ts";
import type { Branches } from "../git/branches.ts";
import { mainBranch } from "../guardrails/guard.ts";
import type { Elsewhere, Found } from "./elsewhere.ts";
import type { Chats } from "./chats.ts";

export const WORK_IN = `mcp__${USER_SERVER}__work_in`;
const MAX_ANSWER = 10_000;

/** So many parts of one chat are worked on at the same time. The next one waits in line, see `RunManager.hasRoom`. */
export const MOST_PARTS = 5;
/** An agent of a part asks for another repo, that one for the next: so deep, and no deeper. */
const MOST_HOPS = 2;
/** So often work is given away in one chat before the user writes again. It ends two agents that keep each other busy. */
const MOST_GIVEN = 20;

/** For every agent that may give work away: in view from the start, or nobody thinks of it. */
export const WORK_IN_TEXT = `# Work in other repos
You can have work done in every repo of the user, connected or not, on this computer or on GitHub, and on another branch of this one: ${WORK_IN} (find it with ToolSearch if you don't see it). When the task needs a change there, start it as soon as you know what has to change, beside your own work. Don't ask whether you may, don't leave it to the user, and never change it from here yourself.`;
/** What the user connected to the chat by hand, as "repo (branch x)". */
export const addedText = (added: readonly string[]): string => (added.length === 0 ? "" : `The user added these to this chat: ${added.join(", ")}. They are part of the job; ${WORK_IN} gives work there.`);
const HOW = `Has a part of this work done in another repo, or on another branch of this one, by an agent there, in a copy and on a branch of its own. The user's own folder is not touched. A repo that is not on this computer yet is fetched. Use it by yourself as soon as it is clear what has to change there; a question or an idea of the user is no reason to change anything. Of a repo of somebody else the user is asked first, by the app.
The same repo and branch again goes on with the agent that is there. For this same repo name the \`branch\`; else leave it out, unless the user named one. ${MOST_PARTS} are worked on at the same time, the next ones wait in line.
Do the part that others build on first. Say with \`merge\` and \`why\` which pull request has to go in first: a reader that takes the old and the new goes before the one that sends the new; an API goes before the one that calls it.
Don't wait for the answer: finish what you can here, say in one line what is being done where, and stop. The result comes as a message to the main agent of the chat. It then checks that all sides fit together, names and formats too, and reads the code there. When everything is done, its last answer has one line for each repo, this one too: the repo, its branch, what changed, what was tested, and whether there is a pull request.`;

interface Row {
  id: string;
  from_thread: string;
  to_thread: string;
  repo: string;
  run_id: string;
  asked_by: string | null;
}

export interface RepoWorkDeps {
  db: DatabaseSync;
  store: ChatStore;
  bus: ChatBus;
  chats: Pick<Chats, "start" | "startIn">;
  elsewhere: Pick<Elsewhere, "find">;
  branches: Pick<Branches, "list" | "listAway">;
  /** The branch it is on now; its agent may have switched it a moment ago. */
  branchOf: (threadId: string) => Promise<string | null>;
  repoMap: RepoMap;
  runs: () => Pick<RunManager, "dispatch" | "stop"> & Partial<Pick<RunManager, "tellMain">>;
  /** It still goes on by itself, with more than one answer. */
  goesOn?: (threadId: string) => boolean;
}

/** One task over several repos: the main agent gives a connected repo its part, as a chat there, and gets the result back. */
export class RepoWork {
  private readonly deps: RepoWorkDeps;
  private readonly kept: Kept;
  private readonly lock = new KeyedLock();
  private off: (() => void) | undefined;

  constructor(deps: RepoWorkDeps) {
    this.deps = deps;
    this.kept = new Kept(deps.db);
  }

  /** Call once the chats have recovered. What ended while the app was closed is told now. */
  start(): void {
    const { bus, db } = this.deps;
    const onEvent = (e: ChatEvent) => {
      if (e.type === "run.upserted") this.look(e.threadId);
    };
    bus.on("event", onEvent);
    this.off = () => bus.off("event", onEvent);
    for (const { to_thread: id } of db.prepare("SELECT DISTINCT to_thread FROM repo_work WHERE told_at IS NULL").all() as unknown as Row[]) this.look(id);
  }

  stop(): void {
    this.off?.();
  }

  tool(threadId: string): OwnTool {
    return {
      name: "work_in",
      about: HOW,
      always: true,
      takes: {
        repo: "The name of the repo, or owner/name",
        task: "What has to be done there and why, complete: the agent there has not seen this chat. Name the exact fields, names and formats both sides must agree on, and what this repo does already. It has the rules and pages of its own repo: don't give it rules of this one",
      },
      mayTake: {
        branch: "Only for a branch that is there already, or when the user named one; needed when it is this same repo. Never the main branch",
        merge: '"first" when the pull request there has to be merged before the one here, "after" when it comes after',
        send: 'Leave it out as long as the user said nothing about sending. "no" = they want nothing pushed or no pull request: nothing is sent from there, now and later. "ask" = after a "no" they now want it: they are asked there once',
        why: "Why in that order, in a few words, for example: web-app calls it",
      },
      run: (given) => this.give(threadId, given),
    };
  }

  /** What is wrong with it, before anybody is asked. Null `branch` = a new one. `lead` = the main chat, all parts are its own. */
  private aim(threadId: string, repo: string, branch: string): { from: Thread; lead: Thread; hop: number; to: Found; branch: string | null; before: Thread | null } {
    const { store, elsewhere } = this.deps;
    const from = store.getThread(threadId);
    if (!from) throw new OwnToolError("This chat is not there any more.");
    const lead = from.partOf === null ? from : store.getThread(from.partOf);
    if (from !== lead && (!lead || lead.deletedAt !== null || lead.archivedAt !== null || !this.isWatched(lead.id))) throw new OwnToolError("This is itself a part of another chat's work, and gives no parts away. Say in your answer what is needed there.");
    if ([from, lead].some((t) => t.interactionMode === "plan" && t.projectId !== WITHOUT_REPO)) throw new OwnToolError("This chat only looks now, so nothing is changed, here or in another repo. Say in your answer what would have to change there.");
    const to = elsewhere.find(repo);
    const wanted = branch.trim() || null;
    if (to.othersFork) throw new OwnToolError(`${to.name} is a fork of somebody else, so nothing is changed there. Tell the user.`);
    if (to.root === null && to.github === null) throw new OwnToolError(`The folder of ${to.name} is gone, and it is not on GitHub. Tell the user.`);
    if (to.projectId === from.projectId && wanted === null) throw new OwnToolError("This is the repo you are in. Do it here, or name the other `branch`.");
    if (to.projectId === from.projectId && wanted === from.branch) throw new OwnToolError(`You are on ${wanted} yourself. Do it here.`);
    if (from !== lead && to.projectId === lead.projectId && (wanted === null || wanted === lead.branch)) throw new OwnToolError(`The main agent of this chat works in ${to.name} itself. It gets your answer: say there what is needed in ${to.name}, with the exact names and formats, and end.`);
    if (wanted !== null && (["main", "master"].includes(wanted.toLowerCase()) || (to.root !== null && mainBranch(to.root).includes(wanted)))) throw new OwnToolError(`Nothing is changed on ${wanted} itself. Leave \`branch\` out or name another one: a new branch starts from ${wanted}.`);
    const hop = from === lead ? 0 : ((store.db.prepare("SELECT MAX(hop) AS hop FROM repo_work WHERE to_thread = ? AND told_at IS NULL").get(threadId) as { hop: number | null }).hop ?? 0) + 1;
    if (hop > MOST_HOPS) throw new OwnToolError("This work was already passed on from one repo to the next, and goes no further. Do your part, and say in your answer what is still needed where: the main agent of the chat gets it.");
    const { n } = store.db.prepare("SELECT count(*) AS n FROM repo_work w JOIN runs r ON r.id = w.run_id WHERE w.from_thread = ?1 AND r.requested_at > COALESCE((SELECT MAX(u.requested_at) FROM runs u JOIN threads t ON t.id = u.thread_id WHERE u.source = 'user' AND (t.id = ?1 OR t.part_of = ?1)), '')").get(lead.id) as { n: number };
    if (n >= MOST_GIVEN) throw new OwnToolError(`Work was given to other repos ${n} times since the user last wrote, and that is the most. Say in your answer what is done and what is still open; it goes on when they write.`);
    const before = this.partsOf(lead.id).findLast((t) => t.id !== threadId && t.projectId === to.projectId && (wanted === null || t.branch === wanted)) ?? null;
    return { from, lead, hop, to, branch: wanted, before };
  }

  /** The user wrote it, so they see what is started. Nobody looks at one that an automation began. */
  private isWatched(threadId: string): boolean {
    return (this.deps.store.startedBy(threadId) ?? "user") === "user";
  }

  /** The chats that do a part of this one's work and are still there. */
  private partsOf(threadId: string): Thread[] {
    const { store } = this.deps;
    return store.partsOf(threadId).flatMap((id) => store.getThread(id) ?? []).filter((t) => t.archivedAt === null);
  }

  /** What the user is asked before work starts somewhere. Null = it is a repo of theirs, it goes on there, or it is refused anyway. */
  asksFirst(threadId: string, given: Record<string, unknown>): { words: string; reason: string } | null {
    const { store, repoMap } = this.deps;
    try {
      const { from, lead, to, branch, before } = this.aim(threadId, String(given.repo ?? ""), String(given.branch ?? ""));
      if (before) return null;
      const words = `work in ${to.name}${branch === null ? "" : ` on the branch ${branch}`}`;
      if (to.closed) return { words, reason: `${to.name} ${to.closed}. The change can be prepared on this computer, but not sent there or made into a pull request.` };
      if (this.isWatched(lead.id)) return null;
      const connected = repoMap.of(from.projectId).neighbours.some((n) => n.github !== null && to.github !== null && n.github.toLowerCase() === `${to.github.owner}/${to.github.name}`.toLowerCase());
      if (connected && branch === null) return null;
      const said = (store.db.prepare("SELECT i.text FROM runs r JOIN items i ON i.run_id = r.id AND i.type = 'user_message' WHERE r.thread_id = ? AND (r.source = 'user' OR i.id <> r.user_item_id)").all(threadId) as { text: string | null }[]).map((r) => r.text ?? "").join("\n");
      if ((to.projectId === from.projectId || names(said, to.name)) && (branch === null || names(said, branch))) return null;
      return { words, reason: `An agent of this chat would make a change there, in a copy of its own${branch === null ? " and on a new branch" : ""}. Your own folder stays as it is, and nothing is sent to GitHub without you.` };
    } catch (err) {
      if (err instanceof OwnToolError) return null;
      throw err;
    }
  }

  private give(threadId: string, given: Record<string, string>): Promise<string> {
    const { db, store, chats, branches, runs, branchOf } = this.deps;
    // One after the other for the whole chat, so two that ask for the same repo at once get the same agent.
    return this.lock.run(store.getThread(threadId)?.partOf ?? threadId, async () => {
      const { from, lead, hop, to, branch, before } = this.aim(threadId, given.repo!, given.branch ?? "");
      const task = given.task!.trim();
      const nameOf = (t: Thread) => store.getProject(t.projectId)?.title ?? "another repo";
      const plain = lead.projectId === WITHOUT_REPO;
      const here = nameOf(lead);
      const asker = from === lead ? null : nameOf(from);
      const same = to.projectId === lead.projectId;
      const send = given.send?.trim().toLowerCase();
      if (before && send === "ask" && !this.kept.mayAsk(before.id)) throw new OwnToolError("The user wanted nothing sent from there and has not said otherwise since. Leave `send` out.");
      // What they said to the part that asks holds for what it asks for.
      const above = [threadId, lead.id].map((id) => this.kept.of(id));
      const keeps = send === "no" || (before ? this.kept.of(before.id) === "no" : above.includes("no"));
      const text = `${task}\n\nThis is the part for ${same ? `the branch ${branch}` : to.name} of a job that is led from a chat ${plain ? "without a repo" : `in ${same ? "another branch of this repo" : here}`}.${asker === null ? "" : ` The agent in ${asker} asked for it.`} Do only this part${plain ? "" : `; ${same ? "the other branch" : here} is taken care of there`}. You are already on the branch for this: commit there and make no other branch.${to.closed ? ` ${to.name} ${to.closed}: only commit, nothing can be sent there.` : keeps ? " The user wants nothing sent: only commit, no push and no pull request." : ""} At the end say what you changed, what was tested and how, and what the other side has to know.`;
      const id = randomUUID();
      const merge = given.merge?.trim().toLowerCase();
      const order = merge === "first" || merge === "after" ? merge : null;
      try {
        let there: string;
        if (before) {
          there = before.id;
          if (send === "no") this.kept.keep(there);
          await runs().dispatch({ commandId: id, threadId: there, text, source: "delegated_result" });
        } else {
          const chat = { commandId: id, mode: "auto" as const, agent: null, text, attachments: [], title: `${lead.title} (${same ? branch : to.name})`.slice(0, 200), source: "delegated_result" as const, partOf: lead.id };
          const start = (f: ChatFrom) => (to.projectId !== null && to.root !== null ? chats.start({ ...chat, projectId: to.projectId, from: f }) : chats.startIn(to.github!, { ...chat, from: f }));
          if (branch !== null) {
            const { rows, own } = to.projectId !== null && to.root !== null ? await branches.list(to.projectId, branch) : await branches.listAway(to.github!, to.projectId, branch);
            const isThere = rows.some((r) => r.name === branch) || own?.branch === branch;
            there = (await start(isThere ? { branch } : { new: branch })).threadId;
          } else {
            // The same branch name in both repos shows what belongs together. A branch that is there already is somebody's own work.
            const mine = plain ? null : await branchOf(lead.id);
            const made = mine === null ? null : await start({ new: mine }).catch((err: unknown) => {
              if (err instanceof AppError && err.code === "conflict") return null;
              throw err;
            });
            there = (made ?? (await start({ new: null }))).threadId;
          }
        }
        const run = db.prepare("SELECT id FROM runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1").get(there) as { id: string };
        db.prepare("INSERT INTO repo_work (id, from_thread, to_thread, repo, run_id, merge_first, merge_why, asked_by, hop) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, lead.id, there, to.name, run.id, order, given.why?.trim().slice(0, 200) || null, asker === null ? null : threadId, hop);
        if (!before && (send === "no" || this.kept.of(threadId) === "no")) this.kept.keep(there);
        else if (!before && above[0] === "ask") this.kept.askFirst(there);
        const waits = this.waitsForOthers(lead.id, there);
        this.say(lead.id, there, id, `${asker === null ? "Work" : `The agent in ${asker} had work`} started in ${to.name}${branch === null ? "" : ` on ${branch}`}, in a copy of its own.${waits ? ` It waits in line: ${MOST_PARTS} others are being worked on.` : ""}`, to.name);
        if (asker !== null) runs().tellMain?.(lead.id, `The agent in ${asker} asked for work in ${to.name}, and an agent does it there now:\n${task.slice(0, 2000)}\nIts result comes to you as a message.`);
        this.look(there);
        return `${before ? "It goes on" : "Started"} in ${to.name}${branch === null ? "" : ` on ${branch}`}.${waits ? ` It waits in line, because ${MOST_PARTS} parts are being worked on.` : ""} The user sees it in the chat, under Agents and under Changes.${to.closed ? ` ${to.name} ${to.closed}, so the change stays on this computer: tell the user.` : keeps ? " Nothing is sent from there." : ""} Its result comes as a message to the main agent of this chat. Don't wait for it.${asker === null ? "" : " If your part can't be finished without it, say in your answer what is missing: the main agent comes back to you."}`;
      } catch (err) {
        throw err instanceof AppError ? new OwnToolError(`It could not be started in ${to.name}. ${err.message}`) : err;
      }
    });
  }

  private waitsForOthers(leadId: string, there: string): boolean {
    const { store } = this.deps;
    return store.getThread(there)?.runState === "queued" && this.partsOf(leadId).filter((t) => t.id !== there && t.runState === "running").length >= MOST_PARTS;
  }

  /** A line in the main chat, also when an agent of a part or a helper started it. */
  private say(leadId: string, there: string, id: string, text: string, repo: string): void {
    const { db, store } = this.deps;
    const run = db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status <> 'queued' ORDER BY ordinal DESC LIMIT 1").get(leadId) as { id: string } | undefined;
    if (run) store.upsertItem({ id: `${id}:started`, threadId: leadId, runId: run.id, type: "notice", status: "completed", text, payload: { progress: true, part: there, repo } });
  }

  /** The user stops the chat and all that is done for it. Nothing comes back to it from there: that would start it again. */
  async stopParts(threadId: string): Promise<void> {
    const { db, store, runs } = this.deps;
    db.prepare("UPDATE repo_work SET told_at = ? WHERE from_thread = ? AND told_at IS NULL").run(new Date().toISOString(), threadId);
    for (const id of store.partsOf(threadId)) if (["running", "waiting", "queued", "limited"].includes(store.getThread(id)?.runState ?? "")) await runs().stop(id);
  }

  /** Its work may be over now. */
  look(threadId: string): void {
    void this.lock.run(`to:${threadId}`, () => this.tell(threadId)).catch((err: unknown) => console.error("the result of work in another repo could not be passed on", err));
  }

  private async tell(threadId: string): Promise<void> {
    const { db, store, runs, goesOn } = this.deps;
    if (goesOn?.(threadId)) return;
    for (const row of db.prepare("SELECT * FROM repo_work WHERE to_thread = ? AND told_at IS NULL ORDER BY rowid").all(threadId) as unknown as Row[]) {
      const told = () => void db.prepare("UPDATE repo_work SET told_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
      const from = store.getThread(row.from_thread);
      if (!from || from.deletedAt !== null || from.archivedAt !== null) {
        told();
        continue;
      }
      const there = store.getThread(threadId);
      const last = there && there.deletedAt === null ? this.answerTo(row.run_id, threadId) : null;
      if (last && !hasEnded(last)) continue;
      const asker = row.asked_by === null ? null : store.getThread(row.asked_by);
      const branch = `${there?.branch ? ` Its branch there is ${there.branch}.` : ""}${asker ? ` The agent in ${store.getProject(asker.projectId)?.title ?? "another repo"} asked for it: if it still needs to know, give it the answer with ${WORK_IN}.` : ""}`;
      const more = (db.prepare("SELECT DISTINCT repo FROM repo_work WHERE asked_by = ? AND told_at IS NULL").all(threadId) as { repo: string }[]).map((r) => r.repo);
      const said = last?.status === "completed" ? store.latestOfType(threadId, "assistant_message")?.text?.trim().slice(0, MAX_ANSWER) : null;
      const text =
        last?.status === "completed"
          ? `The part in ${row.repo} is done.${branch} This is what the agent there says:\n\n${said || "It gave no answer. Look at its chat."}\n\n${more.length === 0 ? "" : `It had work started in ${more.join(" and ")} too; that result comes to you by itself. `}Check that it fits with what was done here, and go on with what is still open. When nothing is, end with one line for each repo: its branch, what changed, what was tested, pull request or not.`
          : `The part in ${row.repo} is not done: ${!last ? "its chat was deleted" : last.status === "failed" ? (last.errorText ?? "something went wrong there") : "the user stopped it"}.${branch} Don't start it again by yourself. Tell the user what this means for the work here.`;
      await runs().dispatch({ commandId: `repo-work:${row.id}`, threadId: from.id, text, source: "delegated_result" });
      told();
    }
  }

  /** The answer to its message, or the newest one that went on from there. */
  private answerTo(runId: string, threadId: string): Run | null {
    const all = this.deps.store.getSnapshot(threadId, { window: false })?.runs ?? [];
    const at = all.findIndex((r) => r.id === runId);
    let last = all[at] ?? null;
    for (const r of all.slice(at + 1)) if (last && r.continuationOfRunId === last.id) last = r;
    return last;
  }
}

/** Not when it goes on by itself later: a limit that is reached, or the app was closed. */
function hasEnded(r: Run): boolean {
  if (r.status === "failed") return r.errorClass !== "usage_limit";
  if (r.status === "interrupted") return r.stopRequestedAt !== null;
  return r.status === "completed" || r.status === "cancelled";
}

/** As a word of its own: "api" is not in "api-server". */
export function names(text: string, name: string): boolean {
  const plain = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w-])${plain}(?![\\w-])`).test(text.toLowerCase());
}

/** Before a call of `work_in` or `get_repo`: what the user has to say yes to first. Null = nothing. */
export function asksFirst({ tool, input }: Pick<ToolCall, "tool" | "input">, { repoWork, elsewhere, map, threadId }: { repoWork: Pick<RepoWork, "asksFirst">; elsewhere: Pick<Elsewhere, "find">; map: Pick<RepoMap, "whole">; threadId: string }): { words: string; reason: string } | null {
  if (tool === WORK_IN) return repoWork.asksFirst(threadId, input);
  if (tool !== GET_REPO) return null;
  try {
    const { name, root, github, unlisted, othersFork, closed } = elsewhere.find(String(input.repo ?? ""));
    const full = github && `${github.owner}/${github.name}`;
    if (root !== null || full === null || (!unlisted && !othersFork && closed === null) || map.whole().repos.some((r) => r.github?.toLowerCase() === full.toLowerCase())) return null;
    const files = typeof input.files === "string" ? input.files.split("\n").map((f) => f.trim()).filter(Boolean) : [];
    if (files.length > 0) return { words: `read a part of ${full} from GitHub`, reason: `${name} is not on this computer. Only these are fetched, for this chat to read: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ` and ${files.length - 8} more` : ""}.` };
    return { words: `get ${full} from GitHub`, reason: `${name} is not on this computer yet. All of it is put into your working folder, and nothing in it is changed.` };
  } catch (err) {
    // The tool itself says what is wrong.
    if (err instanceof OwnToolError) return null;
    throw err;
  }
}
