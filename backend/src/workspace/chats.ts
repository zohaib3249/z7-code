import type { AutoStop } from "../../../shared/auto.ts";
import { AGENT_OF } from "../../../shared/modes.ts";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { notHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatFrom, ChatMode, ChatStart, RepoName, TakenBack } from "../../../shared/work.ts";
import type { Attachments } from "../chats/attachments.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { InteractionMode, RunSource, RuntimeMode, Thread } from "../chats/types.ts";
import type { Branches } from "../git/branches.ts";
import type { Clones } from "../git/clones.ts";
import { AppError } from "../lib/errors.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { CLAUDE_MODELS } from "../providers/claude/models.ts";
import { MODE_NAMES } from "../../../shared/modes.ts";
import { claudes, providerOf, PROVIDERS, whoAnswers } from "../../../shared/providers.ts";
import { SOLO_MODES } from "../skills/solo.ts";
import type { AgentPrograms } from "../providers/programs.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { tilde } from "../skills/places.ts";
import type { Team } from "../team.ts";

/** What Claude may do by itself in each way of working. The guardrails hold in all of them. */
export const MODES: Record<ChatMode, { runtimeMode: RuntimeMode; interactionMode: InteractionMode }> = {
  auto: { runtimeMode: "auto-accept-edits", interactionMode: "default" },
  brainstorm: { runtimeMode: "approval-required", interactionMode: "plan" },
  plan: { runtimeMode: "approval-required", interactionMode: "plan" },
  investigate: { runtimeMode: "approval-required", interactionMode: "plan" },
  debug: { runtimeMode: "auto-accept-edits", interactionMode: "default" },
};

/** A chat without a repo looks things up and changes nothing, in every way of working. */
export const PLAIN = { runtimeMode: "approval-required", interactionMode: "plan" } as const;

export interface NewChat extends ChatStart {
  /** `WITHOUT_REPO` = only a chat; the branch then says nothing. */
  projectId: string;
  /** Left out = made from the message. */
  title?: string;
  source?: RunSource;
}

export const isBusy = ({ runState }: Pick<Thread, "runState">) => runState === "running" || runState === "waiting" || runState === "queued";

/** Nobody picked another model for it. */
const isUsual = ({ model, effort }: Pick<Thread, "model" | "effort">) => model === CLAUDE_MODELS[0]!.id && effort === null;

/** What only Claude can do. `mode` null = a chat from before every chat had one. */
function mayWork(model: string, mode: ChatMode | null): void {
  const provider = providerOf(model);
  if (provider !== "claude" && mode !== null && !SOLO_MODES.includes(mode)) throw new AppError("conflict", `${PROVIDERS[provider]} can't work in ${MODE_NAMES[mode]}: only Claude writes such a plan here. Pick another way of working, or a Claude model.`);
}

/** Starts chats: the user's from the New chat page, and those the app starts itself. */
export class Chats {
  private readonly lock = new KeyedLock();
  /** Keeps when work that goes on by itself stops for the user. */
  /** Work that goes on by itself in this chat: steps, checks, a pull request. */
  goesOn: (threadId: string) => boolean = () => false;
  /** Ends the steps; what is being answered goes on. `why` says so in Steps. */
  leaveSteps: (threadId: string, why: string) => Promise<void> = async () => {};
  onStop: ((threadId: string, stop: AutoStop) => void) | undefined;
  private readonly deps: { store: ChatStore; branches: Branches; clones: Clones; attachments: Attachments; team: Team; dataDir: string; /** What a chat can be given to work with. */ offered: Pick<AgentPrograms, "check">; runs: () => RunManager };

  constructor(deps: Chats["deps"]) {
    this.deps = deps;
  }

  /** The agent of this name there. An agent of another repo is not: then the team. */
  private agentIn(projectId: string | null, name: string) {
    const { agents } = this.deps.team;
    const there = agents.list(projectId).agents.some((a) => a.used && a.name === name) ? name : AGENT_OF.auto;
    return { name: there, agent: agents.snapshot(projectId, there) };
  }

  /** The agent's own model, where it can work: one of another program than Claude does not plan, start by itself or stay when it was switched off. */
  private async ownModel(agent: { model?: string | null } | null, mode: ChatMode, byItself: boolean): Promise<string | null> {
    const own = agent?.model ?? null;
    if (own === null || providerOf(own) === "claude") return own;
    if (byItself || !SOLO_MODES.includes(mode)) return null;
    return this.deps.offered.check(own, null).then(
      () => own,
      () => null,
    );
  }

  /** Another way of working, or another agent, from the next message on. */
  set(threadId: string, mode: ChatMode, agentName: string | null): void {
    const { store, team } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const plain = thread.projectId === WITHOUT_REPO && thread.partOf === null;
    const same = agentName === thread.agentType;
    const agent = same ? thread.agentSnapshot : agentName === null ? null : team.agents.snapshot(plain ? null : thread.projectId, agentName);
    const its = same ? null : ((agent as { model?: string | null } | null)?.model ?? null);
    // The conversation stays with the program that has it.
    const own = its !== null && providerOf(its) === providerOf(thread.model) ? its : null;
    mayWork(own ?? thread.model, mode);
    store.setWay(threadId, { ...(plain ? PLAIN : MODES[mode]), mode, agentType: agentName, agentSnapshot: agent, ...(own === null ? { model: thread.model, effort: thread.effort } : { model: own, effort: null }) });
  }

  /** Another model from the next message on, also for those that wait. */
  async setModel(threadId: string, model: string, effort: string | null): Promise<void> {
    const { store, offered } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (thread.model === model && thread.effort === effort) return;
    const to = providerOf(model);
    if (to !== "claude") {
      const name = PROVIDERS[to];
      mayWork(model, thread.mode);
      if (thread.partOf !== null) throw new AppError("conflict", `This chat does a part for another chat, and only Claude can do that. Start a new chat to work with ${name}.`);
      if (store.partsOf(threadId).length > 0) throw new AppError("conflict", `This chat has other repos or folders, and only Claude works in more than one. Take them off first, or start a new chat with ${name}.`);
    }
    await offered.check(model, effort);
    // Steps run only with Claude: they end, and the answer being written now is finished first.
    if (to !== "claude" && this.goesOn(threadId)) await this.leaveSteps(threadId, `You switched to ${PROVIDERS[to]}, so the steps stopped. ${PROVIDERS[to]} answers your next message; the answer being written now is finished first. Tests, review and the pull request don't run by themselves.`);
    store.setModel(threadId, model, effort);
  }

  /**
   * A chat without a repo works in this one from the next message on: Claude goes on with what it knows, in the folder
   * there. One that has a repo gets it on its list; the thread that stands for it there comes back.
   */
  connect(threadId: string, to: string | RepoName, from: ChatFrom): Promise<{ threadId: string }> {
    const { store, branches, clones, team } = this.deps;
    return this.lock.run(`connect:${threadId}`, async () => {
      const thread = store.getThread(threadId);
      if (!thread) throw threadNotFound();
      if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is archived. Bring it back first, then connect a repo.");
      if (thread.partOf !== null) throw new AppError("conflict", "This is a part of another chat. Add the repo in the main chat.");
      const plain = thread.projectId === WITHOUT_REPO;
      if (plain && isBusy(thread)) throw new AppError("conflict", `${whoAnswers(thread.model)} is answering. Connect the repo when the answer is done.`);
      const put = async (projectId: string): Promise<{ id: string; there: Thread }> => {
        const project = store.getProject(projectId);
        if (!project) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
        if (!plain && projectId === thread.projectId && ("here" in from ? thread.workspaceKind === "existing" : "branch" in from && from.branch === thread.branch)) throw new AppError("conflict", "This chat works there already. Pick another branch.");
        const known = store.partsOf(threadId).flatMap((id) => store.getThread(id) ?? []).find((t) => t.projectId === projectId && ("here" in from ? t.workspaceKind === "existing" : "branch" in from && t.branch === from.branch));
        if (known) return { id: known.id, there: known };
        const coming = clones.coming(projectId);
        // What was picked before there was a repo holds in it too.
        const mode = (plain ? thread.mode : null) ?? "auto";
        const { name, agent } = this.agentIn(coming ? notHere(coming) : projectId, (plain ? thread.agentType : null) ?? AGENT_OF[mode]);
        const place = await branches.reserve(projectId, from);
        const way = { ...MODES[mode], mode, agentType: name, agentSnapshot: agent, ...(isUsual(thread) ? { model: claudes(agent?.model) ?? project.defaultModel ?? thread.model, effort: null } : { model: thread.model, effort: thread.effort }), projectId, workspaceKind: place.kind, branch: place.branch, worktreePath: place.path, baseRef: place.base };
        const there = plain ? store.moveThread(threadId, way) : store.createThread({ ...way, title: project.title, partOf: threadId });
        return { id: there.id, there };
      };
      const { id, there } = await (typeof to === "string" ? put(to) : clones.use(to, put));
      const coming = clones.coming(there.projectId) !== null;
      if (there.worktreeState !== "ready" && !(plain && coming)) {
        const made = this.folderReady(id).catch((err: unknown) => console.error("the folder of a repo is tried again with the next message", err));
        // One that comes from GitHub takes longer; the page shows how far it is.
        if (!coming) await made;
      }
      this.told();
      return { threadId: id };
    });
  }
  /** A folder that is there already goes on the list as it is. Null project = it has no git. */
  async addPlace(lead: Thread, projectId: string | null, path: string): Promise<string> {
    const { id } = this.deps.store.createThread({ ...MODES.auto, mode: "auto", model: lead.model, projectId: projectId ?? WITHOUT_REPO, title: basename(path), workspaceKind: "existing", worktreePath: path, partOf: lead.id });
    this.deps.store.setWorkspace(id, { worktreeState: "ready" });
    await this.deps.branches.follow(id);
    this.told();
    return id;
  }
  /** Makes the folder of one on the list, if it is not there. */
  async folderReady(id: string): Promise<string> {
    const { store, branches } = this.deps;
    const there = store.getThread(id);
    if (!there) throw threadNotFound();
    const lead = there.partOf === null ? there : (store.getThread(there.partOf) ?? there);
    try {
      return there.projectId === WITHOUT_REPO ? there.worktreePath! : (await branches.prepare(there, lead.title, AbortSignal.timeout(15 * 60_000))).path;
    } finally {
      this.told();
    }
  }
  /** It could not be made after all. */
  async takeOff(id: string): Promise<void> {
    const { store, branches, clones } = this.deps;
    const there = store.getThread(id);
    if (!there || there.partOf === null) return;
    store.deleteThread(id);
    if (there.workspaceKind === "new" && there.worktreePath !== null) await branches.release(there.worktreePath, null);
    await clones.tidy(there.projectId);
    this.told();
  }
  private told(): void {
    this.deps.team.changes.tell("helpers");
    this.deps.team.changes.tell("files");
  }

  /** Takes one off the list with `off`; its files stay. The chat's own repo is let go only when nothing was changed there: it would be out of sight. */
  disconnect(threadId: string, look: { changed: (threadId: string) => Promise<number>; off: (threadId: string) => Promise<unknown> }): Promise<void> {
    const { store, branches, clones } = this.deps;
    return this.lock.run(`connect:${threadId}`, async () => {
      const thread = store.getThread(threadId);
      if (!thread) throw threadNotFound();
      const { projectId, worktreePath: path } = thread;
      if (projectId === WITHOUT_REPO && thread.partOf === null) return;
      const name = store.getProject(projectId)?.title ?? "the repo";
      if (isBusy(thread)) throw new AppError("conflict", `${whoAnswers(thread.model)} is working in ${name}. Wait until it is done, or press Stop.`);
      if (thread.partOf !== null) {
        await look.off(threadId);
        return this.told();
      }
      if (store.partsOf(threadId).length > 0) throw new AppError("conflict", `This chat has other repos or folders. Take them off first, ${name} last.`);
      // What is in the user's own folder is theirs and stays there.
      const files = thread.workspaceKind === "existing" ? 0 : await look.changed(threadId);
      const left = await branches.leftover(path, threadId);
      if (files > 0 || (left !== null && left.files + left.commits > 0)) throw new AppError("conflict", `${files > 0 ? (files === 1 ? "1 file was" : `${files} files were`) : "Something was"} changed in ${name}, so it stays connected. See Changes. To drop the work, delete the chat.`);
      const kept = thread.agentType === null ? null : this.agentIn(null, thread.agentType);
      store.moveThread(threadId, { projectId: WITHOUT_REPO, workspaceKind: "existing", branch: null, worktreePath: null, baseRef: null, ...PLAIN, mode: thread.mode, agentType: kept?.name ?? null, agentSnapshot: kept?.agent ?? null, model: thread.model, effort: thread.effort });
      if (path !== null) await branches.release(path, left);
      await clones.tidy(projectId);
      this.told();
    });
  }

  /** Where the chat works, made if it is not there yet. Without a repo that is an empty folder of its own. */
  async folderFor(thread: Thread, text: string, signal: AbortSignal): Promise<{ path: string; notes: string[] }> {
    const [made, said] = await Promise.all([this.madeFor(thread, text, signal), this.deps.team.tickets.ready(thread.id, signal)]);
    const ready = await this.listReady(thread.id);
    const { store, branches } = this.deps;
    const repos = [thread.id, ...store.partsOf(thread.id)].filter((id) => store.getThread(id)?.projectId !== WITHOUT_REPO);
    const fresh = signal.aborted ? [] : (await Promise.all(repos.map((id) => branches.freshen(id, signal)))).flat();
    return { path: made.path, notes: [...made.notes, ...said, ...ready, ...new Set(fresh)] };
  }
  /** One that was put away while nobody used it, or could not be made before. */
  private async listReady(threadId: string): Promise<string[]> {
    const { store } = this.deps;
    const gone = store.partsOf(threadId).flatMap((id) => store.getThread(id) ?? []).filter((t) => t.projectId !== WITHOUT_REPO && (t.worktreePath === null || !existsSync(t.worktreePath)));
    return (await Promise.all(gone.map((t) => this.folderReady(t.id).then(() => [], (err: unknown) => [`${t.title} is not there now. ${err instanceof AppError ? err.message : "Its folder could not be made."}`])))).flat();
  }
  private async madeFor(thread: Thread, text: string, signal: AbortSignal): Promise<{ path: string; notes: string[] }> {
    if (thread.projectId !== WITHOUT_REPO) return this.deps.branches.prepare(thread, text, signal);
    const path = this.plainFolder(thread.id);
    const before = thread.worktreePath;
    // A session from the terminal goes on where it ran.
    if (before !== null && before !== path) {
      if (existsSync(before)) return { path: before, notes: [] };
      return { path: this.emptyFolder(thread.id, path), notes: [`The folder ${tilde(before)} is gone, so ${whoAnswers(thread.model)} goes on in an empty one.`] };
    }
    return { path: this.emptyFolder(thread.id, path), notes: [] };
  }
  private emptyFolder(threadId: string, path: string): string {
    mkdirSync(path, { recursive: true });
    if (this.deps.store.getThread(threadId)?.worktreePath !== path) this.deps.store.setWorkspace(threadId, { worktreePath: path, worktreeState: "ready" });
    return path;
  }
  /** The chat is deleted. */
  removePlainFolder(threadId: string): void {
    rmSync(this.plainFolder(threadId), { recursive: true, force: true });
  }
  private plainFolder(threadId: string): string {
    return join(this.deps.dataDir, "plain-chats", threadId);
  }

  /** The same in a repo on GitHub. If it is not on this computer yet, getting it is the first step of the chat. */
  async startIn(repo: RepoName, c: Omit<NewChat, "projectId">): Promise<{ threadId: string }> {
    const made = this.deps.store.threadOfCommand(c.commandId);
    return made === null ? this.deps.clones.use(repo, (projectId) => this.start({ ...c, projectId })) : { threadId: made };
  }

  /**
   * A chat to change a branch by hand, in the editor: with its folder, and nothing is asked of Claude.
   * The one that is given is used when it is still there; a branch that is open in the user's own folder is changed there.
   */
  async openIn(repo: RepoName, { branch, title, threadId }: { branch: string; title: string; threadId: string | null }): Promise<{ threadId: string; path: string }> {
    const { store, branches, clones, team } = this.deps;
    const before = threadId === null ? null : store.getThread(threadId);
    const known = before && before.archivedAt === null && before.branch === branch ? before : null;
    // The folder comes after: getting the repo waits for the same lock.
    const thread =
      known ??
      (await clones.use(repo, async (projectId) => {
        const coming = clones.coming(projectId);
        const agent = team.agents.snapshot(coming ? notHere(coming) : projectId, AGENT_OF.auto);
        const own = coming ? null : (await branches.list(projectId)).own?.branch;
        const place = await branches.reserve(projectId, own === branch ? { here: true } : { branch });
        return store.createThread({ projectId, title, model: claudes(agent?.model) ?? store.getProject(projectId)?.defaultModel ?? CLAUDE_MODELS[0]!.id, ...MODES.auto, mode: "auto", agentType: AGENT_OF.auto, agentSnapshot: agent, workspaceKind: place.kind, branch: place.branch, worktreePath: place.path, baseRef: place.base });
      }));
    try {
      return { threadId: thread.id, path: (await this.folderFor(thread, "", AbortSignal.timeout(15 * 60_000))).path };
    } catch (err) {
      if (known === null) {
        store.deleteThread(thread.id);
        if (thread.workspaceKind === "new" && thread.worktreePath !== null) await branches.release(thread.worktreePath, null);
        await clones.tidy(thread.projectId);
      }
      throw err;
    }
  }

  /** While its repo is still on the way: the chat is gone, and what was written comes back. */
  async takeBack(threadId: string): Promise<TakenBack> {
    const { store, branches, clones, attachments, runs, team } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const repo = clones.coming(thread.projectId);
    if (!repo) throw new AppError("conflict", `The repo is on this computer now and ${whoAnswers(thread.model)} has started. Press Stop to stop it.`);
    const copy = thread.worktreePath === null ? null : branches.copyAt(thread.worktreePath);
    const messages = (store.getSnapshot(threadId, { window: false })?.items ?? []).filter((i) => i.type === "user_message" && i.status !== "cancelled");
    const files = messages.flatMap((m) => (m.payload as { attachments?: TakenBack["files"] } | null)?.attachments ?? []);
    const from: ChatFrom = thread.workspaceKind === "existing" ? { here: true } : copy === null ? { new: null, base: thread.baseRef } : copy.isNew ? { new: copy.branch, base: copy.baseBranch } : { branch: copy.branch };
    const ticket = team.tickets.of(threadId)?.key ?? null;
    await runs().remove(threadId);
    await team.tickets.removeOf(threadId);
    attachments.free(threadId);
    if (thread.worktreePath !== null) await branches.release(thread.worktreePath, null);
    await clones.tidy(thread.projectId);
    return { repo, text: messages.map((m) => m.text ?? "").filter(Boolean).join("\n\n"), files, mode: thread.mode ?? "auto", agent: thread.agentType, from, ticket };
  }

  /** The chat with its first message, in line or already being answered. The same `commandId` makes one chat. */
  start(c: NewChat): Promise<{ threadId: string }> {
    const { store, branches, clones, attachments, team, runs, offered } = this.deps;
    return this.lock.run(c.commandId, async () => {
      const made = store.threadOfCommand(c.commandId);
      if (made !== null) return { threadId: made };
      if (c.text.trim() === "" && c.attachments.length === 0 && !c.ticket) throw new AppError("bad_request", "Write what should be done, then start.");
      const plain = c.projectId === WITHOUT_REPO;
      const project = store.getProject(c.projectId);
      if (!project && !plain) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
      attachments.check(c.attachments);
      if (c.model !== undefined) {
        mayWork(c.model, c.mode);
        await offered.check(c.model, c.effort ?? null);
      }
      // One that was picked must be there; one that is only named in the message is taken when Jira knows it.
      const ticket = c.ticket ? await team.tickets.read(c.ticket) : await team.tickets.named(c.text);
      const picked = c.ticket ? ticket : null;
      const text = picked && c.text.trim() === "" ? `${plain ? "Tell me what this ticket is about:" : "Work on the ticket"} ${picked.key}, “${picked.title}”.` : c.text;
      const title = c.title ?? (picked ? `${picked.key} ${picked.title}`.slice(0, 200) : undefined);
      const coming = clones.coming(c.projectId);
      const agentName = c.agent ?? AGENT_OF[c.mode];
      const agent = team.agents.snapshot(plain ? null : coming ? notHere(coming) : c.projectId, agentName);
      const own = c.model === undefined ? await this.ownModel(agent, c.mode, c.source !== undefined) : null;
      const place = plain ? { kind: "existing" as const, branch: null, path: null, base: null } : await branches.reserve(c.projectId, c.from);
      const thread = store.createThread({
        projectId: c.projectId,
        ...(title === undefined ? {} : { title }),
        model: c.model ?? own ?? project?.defaultModel ?? CLAUDE_MODELS[0]!.id,
        effort: c.model === undefined ? null : (c.effort ?? null),
        account: c.account ?? null,
        ...(plain ? PLAIN : MODES[c.mode]),
        mode: c.mode,
        agentType: agentName,
        agentSnapshot: agent,
        workspaceKind: place.kind,
        branch: place.branch,
        worktreePath: place.path,
        baseRef: place.base,
      });
      try {
        if (ticket) team.tickets.keep(thread.id, ticket);
        if (c.stop && !plain) this.onStop?.(thread.id, c.stop);
        const files = attachments.claim(c.attachments, thread.id);
        await runs().dispatch({ commandId: c.commandId, threadId: thread.id, text, attachments: files, ...(c.source === undefined ? {} : { source: c.source }) });
      } catch (err) {
        // A chat without its first message is of no use to anyone.
        store.deleteThread(thread.id);
        if (ticket) team.tickets.unlink(thread.id);
        if (place.path !== null) await branches.release(place.path, null);
        throw err;
      }
      return { threadId: thread.id };
    });
  }
}
