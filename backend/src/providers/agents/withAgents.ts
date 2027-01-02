import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { ContextSaid } from "../../../../shared/context.ts";
import { type ModelOption, providerOf, PROVIDERS, whoAnswers } from "../../../../shared/providers.ts";
import { isFull, roomsText, roomText, type Rooms } from "../../limits/room.ts";
import { AppError } from "../../lib/errors.ts";
import { type OwnTool, OwnToolError } from "../../tools/ownServer.ts";
import { ProviderStartError } from "../errors.ts";
import type { Addition, HelperBack, ModelTokens, Provider, ProviderEvent, ProviderSession, SessionAgent, SessionHelper, SessionOptions, SessionSkills, StartedAs, ToolCall, ToolCheck, ToolVerdict, TurnInput } from "../types.ts";
import { type Asked, modelMeant, modelsText, START_AGENTS, startAgentsTool } from "./tool.ts";

/** How many one answer starts with this tool. */
export const MOST_IN_ANSWER = 12;
const STOPPED = "This agent was stopped before it was done.";
/** Before an answer of one it started. */
const HELPER_DONE = "An agent you started is done. Its answer:";
const startedText = (started: readonly { title: string; id: string; about: string; model: string }[]) =>
  `Started, working in the background now:\n${started.map((a) => `- ${a.title}: ${a.about} (agentId ${a.id}, with ${whoAnswers(a.model)} ${a.model})`).join("\n")}\nEach answer comes to you by itself as soon as that agent is done. Don't wait or ask for them: go on with what else there is, or end your turn with one short sentence. The user may write meanwhile: answer them.`;

/** One from before, as the chat has it. */
export interface Earlier {
  name: string;
  model: string;
  /** Its conversation, by its program's own name. */
  session: string;
  /** What it was counted for until now. */
  dollars: number;
  tokens: readonly ModelTokens[];
}
export interface AgentsDeps {
  check: ToolCheck;
  /** What an agent of the chat is told and may do, when it works with this model. An AppError says why it can't. */
  skillsOf(threadId: string, name: string, model: string): { main: SessionAgent; helper: SessionHelper; skills: SessionSkills };
  models: {
    /** What can be used, as far as it is known now. */
    usable(): ModelOption[];
    /** Refuses what can't be used, in words for the user. */
    check(model: string, effort: string | null): Promise<void>;
  };
  earlier(threadId: string, agentId: string): Earlier | null;
  back?: HelperBack;
  /** How much of each program's plan is used, as far as it is known now. */
  rooms?: () => Rooms;
}

/** The id a call of a started agent has in the chat. Claude's are its own everywhere, those of others count from one. */
const inChat = (as: Pick<StartedAs, "id">, model: string, id: string): string => (providerOf(model) === "claude" ? id : `${as.id}:${id}`);

/** The same call as the checks know it: made by an agent that the main one started. */
export function asStartedBy(opts: SessionOptions, call: ToolCall): { opts: SessionOptions; call: ToolCall } {
  const { as } = opts;
  if (as === undefined) return { opts, call };
  const { as: _, ...rest } = opts;
  return {
    opts: { ...rest, ...(opts.skills === undefined ? {} : { skills: { ...opts.skills, agent: as.main } }) },
    call: { ...call, helper: as.name, helperId: as.id, startedBy: as.call, above: [], ...(call.callId === undefined ? {} : { callId: inChat(as, opts.model.model, call.callId) }) },
  };
}

/**
 * Lets the agent of every chat start others that work with any model of any program. Each is a process of its own, like
 * the one of a chat. For the rest of the app it is a helper like Claude Code's: its steps, questions and costs come as
 * events of the chat, under the call that started it. So names, graph, cards and Stop are the same.
 */
export class WithAgents implements Provider {
  readonly id = "claude";
  private readonly inner: Provider;
  private readonly deps: AgentsDeps;
  private readonly chats = new Map<string, MainSession>();

  constructor(inner: Provider, deps: AgentsDeps) {
    this.inner = inner;
    this.deps = deps;
  }

  sessionKey(opts: SessionOptions): string {
    return this.inner.sessionKey(opts);
  }

  async openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession> {
    const session = new MainSession(await this.inner.openSession(opts, signal), opts, this.inner, this.deps);
    this.chats.set(opts.threadId, session);
    session.on("exit", () => {
      if (this.chats.get(opts.threadId) === session) this.chats.delete(opts.threadId);
    });
    return session;
  }

  /** Null = its agent starts nobody. */
  tool(threadId: string, skills: SessionSkills | undefined, claude: boolean): OwnTool | null {
    const helpers = skills?.agent?.helpers ?? [];
    if (helpers.length === 0) return null;
    return startAgentsTool({
      claude,
      helpers,
      models: this.deps.models.usable(),
      rooms: roomsText(this.deps.rooms?.() ?? {}, this.deps.models.usable()),
      start: async (callId, asked, signal) => {
        const chat = this.chats.get(threadId);
        if (!chat) throw new OwnToolError("This chat is not open any more, so nobody was started.");
        return chat.start(callId ?? `start-${randomUUID()}`, asked, signal);
      },
    });
  }
}

interface Child {
  as: StartedAs;
  model: string;
  turn: string;
  stop: AbortController;
  session: ProviderSession | null;
}

class MainSession extends EventEmitter<{ event: [ProviderEvent]; exit: [] }> implements ProviderSession {
  readonly threadId: string;
  private readonly inner: ProviderSession;
  private readonly opts: SessionOptions;
  private readonly provider: Provider;
  private readonly deps: AgentsDeps;
  private readonly children = new Map<string, Child>();
  /** The answer that goes on. */
  private turn: { id: string; started: number } | null = null;
  /** Calls of our tool: not shown beside the agents they start, only when they started none. */
  private readonly calls = new Map<string, Extract<ProviderEvent, { type: "tool.started" }>>();
  /** Those of them that started somebody. */
  private readonly began = new Set<string>();
  /** Questions of ours, before one starts. */
  private readonly asking = new Map<string, (yes: boolean, text?: string) => void>();
  /** What all of them used since this process began, on top of what it counts itself. */
  private used: { dollars: number; tokens: ModelTokens[] } = { dollars: 0, tokens: [] };
  /** The main agent is in one of its own turns. False while it only waits for the agents it started. */
  private innerBusy = false;
  /** What goes to the main agent as soon as it is free: the user's messages and the answers of those it started. */
  private pending: Addition[] = [];
  /** What its turns of this answer used, summed up for the one end the app is told. */
  private spent: { dollars: number; tokens: ModelTokens[] } = { dollars: 0, tokens: [] };

  constructor(inner: ProviderSession, opts: SessionOptions, provider: Provider, deps: AgentsDeps) {
    super();
    this.inner = inner;
    this.opts = opts;
    this.threadId = inner.threadId;
    this.provider = provider;
    this.deps = deps;
    inner.on("event", (e) => this.heard(e));
    inner.on("exit", () => {
      this.stopAll();
      this.emit("exit");
    });
  }

  get key(): string {
    return this.inner.key;
  }

  send(turn: TurnInput): void {
    this.turn = { id: turn.turnId, started: 0 };
    this.pending = [];
    this.spent = { dollars: 0, tokens: [] };
    try {
      this.innerBusy = true;
      this.inner.send(turn);
    } catch (err) {
      this.turn = null;
      this.innerBusy = false;
      throw err;
    }
  }
  /** While agents it started work the answer goes on, so what the user writes is taken now, not after all of them. */
  add(what: Addition): boolean {
    if (this.turn === null) return false;
    if (this.innerBusy && this.pending.length === 0 && this.inner.add(what)) return true;
    if (!this.waitsForOwn()) return false;
    this.pending.push(what);
    this.flush();
    return true;
  }
  /** Those it started in this answer still work. */
  private waitsForOwn(): boolean {
    return this.turn !== null && [...this.children.values()].some((c) => c.turn === this.turn!.id);
  }
  /** Into the turn that goes on when it can take it now, else as a turn of its own once the last one is over. */
  private flush(): void {
    if (this.turn === null || this.pending.length === 0) return;
    if (this.innerBusy) {
      while (this.pending.length > 0 && this.inner.add(this.pending[0]!)) this.pending.shift();
      return;
    }
    const all = this.pending.splice(0);
    const images = all.flatMap((a) => a.images ?? []);
    this.innerBusy = true;
    try {
      this.inner.send({ turnId: all.length === 1 && all[0]!.from === "user" && all[0]!.id ? all[0]!.id : randomUUID(), text: all.map((a) => a.text).join("\n\n"), ...(images.length === 0 ? {} : { images }) });
    } catch (err) {
      this.innerBusy = false;
      console.error(`chat ${this.threadId} could not be given what came meanwhile`, err);
    }
  }
  context(): Promise<ContextSaid | null> {
    return this.inner.context?.() ?? Promise.resolve(null);
  }
  canShorten(): boolean {
    return this.inner.canShorten?.() ?? true;
  }

  answer(requestId: string, allow: boolean, text?: string, input?: Record<string, unknown>): boolean {
    const start = this.asking.get(requestId);
    if (start) {
      this.asking.delete(requestId);
      start(allow, text);
      return true;
    }
    for (const { as, session } of this.children.values()) if (requestId.startsWith(`${as.id}:`)) return session?.answer(requestId.slice(as.id.length + 1), allow, text, input) ?? false;
    return this.inner.answer(requestId, allow, text, input);
  }

  async interrupt(): Promise<void> {
    const stopped = this.inner.interrupt();
    this.stopAll();
    // It only waited for its agents: no turn of its own is there to end.
    if (!this.innerBusy && this.turn !== null) this.end({ type: "turn.done", turnId: this.turn.id, status: "interrupted" });
    await stopped;
  }
  async close(): Promise<void> {
    const open = [...this.children.values()];
    this.stopAll();
    await Promise.all([this.inner.close(), ...open.map((c) => c.session?.close())]);
  }
  private stopAll(): void {
    for (const c of this.children.values()) c.stop.abort();
    for (const [id, settle] of [...this.asking]) {
      this.asking.delete(id);
      this.emit("event", { type: "approval.closed", requestId: id });
      settle(false);
    }
  }

  private heard(e: ProviderEvent): void {
    if (e.type === "tool.started" && e.name === START_AGENTS) return void this.calls.set(e.toolUseId, e);
    if (e.type === "tool.done") {
      const call = this.calls.get(e.toolUseId);
      this.calls.delete(e.toolUseId);
      if (this.began.has(e.toolUseId)) return;
      if (call) this.emit("event", call);
    }
    if (e.type === "turn.done") {
      this.innerBusy = false;
      this.spent = { dollars: this.spent.dollars + (e.totalCostUsd ?? 0), tokens: summed([...this.spent.tokens, ...(e.totalUsage ?? [])]) };
      // Agents it started still work: the answer goes on, and the main agent is free for the user meanwhile.
      if (e.status === "completed" && this.turn !== null && (this.waitsForOwn() || this.pending.length > 0)) {
        this.emit("event", { type: "main.rests" });
        return this.flush();
      }
      return this.end(e);
    }
    this.emit("event", e);
    // Between two of its steps it can take what waits.
    if (e.type === "tool.done") this.flush();
  }
  /** The one end of the answer the app is told, with all its turns counted. */
  private end(e: Extract<ProviderEvent, { type: "turn.done" }>): void {
    const turnId = this.turn?.id ?? e.turnId;
    const { dollars, tokens } = this.spent;
    this.stopAll();
    this.turn = null;
    this.pending = [];
    this.spent = { dollars: 0, tokens: [] };
    this.calls.clear();
    this.began.clear();
    this.emit("event", this.withUsed({ ...e, turnId, ...(tokens.length === 0 && dollars === 0 ? {} : { totalCostUsd: dollars, totalUsage: tokens }) }));
  }
  private withUsed(e: Extract<ProviderEvent, { type: "turn.done" }>): ProviderEvent {
    const { dollars, tokens } = this.used;
    if (tokens.length === 0 && dollars === 0) return e;
    return { ...e, totalCostUsd: (e.totalCostUsd ?? 0) + dollars, totalUsage: summed([...(e.totalUsage ?? []), ...tokens]) };
  }

  // ---------- those it starts ----------

  async start(callId: string, asked: readonly Asked[], signal: AbortSignal | undefined): Promise<string> {
    const { turn } = this;
    if (turn === null) throw new OwnToolError("The answer is over, so nobody was started.");
    if (turn.started + asked.length > MOST_IN_ANSWER) throw new OwnToolError(`This answer started ${turn.started} agents with this tool already, and ${MOST_IN_ANSWER} are the most. Do the rest yourself, or tell the user what is still open.`);
    // First all is clear, then somebody starts: half of them would be worse than none.
    const ready: Awaited<ReturnType<MainSession["prepared"]>>[] = [];
    for (const one of asked) ready.push(await this.prepared(one));
    if (this.turn !== turn || signal?.aborted) throw new OwnToolError("This was stopped, so nobody was started.");
    turn.started += asked.length;
    const mine: Child[] = [];
    const off = () => mine.forEach((c) => c.stop.abort());
    signal?.addEventListener("abort", off, { once: true });
    this.began.add(callId);
    try {
      const works: Promise<string>[] = [];
      for (const [i, one] of ready.entries()) {
        const { main, helper, model, earlier, asked: a } = one;
        const as: StartedAs = { name: helper.name, title: helper.title, id: a.agentId ?? `own-${randomUUID().replaceAll("-", "").slice(0, 12)}`, call: `${callId}-${i + 1}`, main };
        const child: Child = { as, model, turn: turn.id, stop: new AbortController(), session: null };
        if (signal?.aborted || this.turn !== turn) child.stop.abort();
        mine.push(child);
        this.children.set(as.id, child);
        const input = { subagent_type: helper.name, description: a.description, prompt: a.prompt, model, ...(earlier === null ? {} : { wakes: as.id }) };
        this.tell(child, { type: "tool.started", toolUseId: as.call, name: "Agent", input });
        this.tell(child, { type: "helper.named", toolUseId: as.call, agentId: as.id });
        // One after the other: each is looked at beside those that work already.
        const may = await this.may(child, input);
        works.push(this.work(child, one, may.answer));
      }
      this.emit("event", { type: "main.rests" });
      // They work beside the main agent, like Claude Code's own in the background: each answer comes to it when it is done.
      for (const [i, work] of works.entries()) {
        const child = mine[i]!;
        void work.then((said) => {
          this.children.delete(child.as.id);
          if (this.turn?.id !== child.turn) return;
          this.pending.push({ from: "app", text: `${HELPER_DONE}\n\n${said}` });
          this.flush();
        });
      }
      return startedText(mine.map((c, i) => ({ title: c.as.title, id: c.as.id, about: ready[i]!.asked.description, model: c.model })));
    } catch (err) {
      for (const c of mine) this.children.delete(c.as.id);
      throw err;
    } finally {
      signal?.removeEventListener("abort", off);
    }
  }
  private get main() {
    return this.opts.skills!.agent!;
  }

  private async prepared(asked: Asked) {
    const { models, skillsOf, earlier: before } = this.deps;
    const earlier = asked.agentId === null ? null : before(this.threadId, asked.agentId);
    if (asked.agentId !== null && earlier === null) throw new OwnToolError(`${asked.agentId} is not there any more, or never got to work. Start a new one, with all it needs to know.`);
    if (asked.agentId !== null && this.children.has(asked.agentId)) throw new OwnToolError(`${asked.agentId} still works. Its answer comes by itself.`);
    const name = earlier?.name ?? asked.agent;
    const helper = this.main.helpers.find((h) => h.name === name) ?? this.main.helpers.find((h) => h.title.toLowerCase() === name.toLowerCase());
    if (!helper) throw new OwnToolError(`There is no agent “${name}” in this chat. There are: ${this.main.helpers.map((h) => h.name).join(", ")}.`);
    const usable = models.usable();
    // Claude has the Agent tool for its own models: without a model named here it would quietly get one of Claude's, and take it for another program.
    if (earlier === null && asked.model === null && providerOf(this.opts.model.model) === "claude" && (helper.model === null || providerOf(helper.model) === "claude")) {
      throw new OwnToolError(`Nobody was started: name a model for each agent, from this list. For one of Claude's own models use the Agent tool.\nModels that can be used now:\n${modelsText(usable.filter((m) => m.provider !== "claude"))}`);
    }
    // It can't take its conversation into another program.
    const model = earlier?.model ?? (asked.model === null ? (helper.model ?? this.opts.model.model) : (modelMeant(asked.model, usable) ?? asked.model));
    const effort = model === this.opts.model.model ? this.opts.model.effort : null;
    const rooms = this.deps.rooms?.() ?? {};
    if (isFull(rooms, model)) {
      const room = usable.filter((m) => !isFull(rooms, m.id) && !(providerOf(this.opts.model.model) === "claude" && m.provider === "claude"));
      throw new OwnToolError(`Nobody was started: ${roomText(providerOf(model), rooms[providerOf(model)])}. ${earlier === null ? "Pick a model of a program that has room" : `It can only go on with ${PROVIDERS[providerOf(model)]}: start a new one with another model, and give it all it needs to know`}.\n${roomsText(rooms, usable)}${room.length === 0 ? "" : `\nModels that have room:\n${modelsText(room)}`}`);
    }
    try {
      await models.check(model, effort);
      return { asked, earlier, model, effort, ...skillsOf(this.threadId, helper.name, model) };
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      const list = asked.model === null ? "" : modelsText(usable);
      throw new OwnToolError(`Nobody was started: ${err.message}${list === "" ? "" : `\nModels that can be used now:\n${list}`}`);
    }
  }

  /** The same check as for one of Claude Code's own, and the same card: that one is not waited for here. `answer` null = go. */
  private async may({ as, stop }: Child, input: Record<string, unknown>): Promise<{ answer: Promise<string | null> }> {
    const { cwd } = this.opts;
    let verdict: ToolVerdict;
    try {
      verdict = await this.deps.check(this.opts, { tool: "Agent", input, cwd, helper: null, callId: as.call });
    } catch (err) {
      console.error("an agent could not be checked before its start", err);
      verdict = { decision: "block", reason: "Blocked: it could not be checked, so it was not started." };
    }
    if (verdict.decision === "block") return { answer: Promise.resolve(verdict.reason ?? "Blocked.") };
    if (verdict.decision === "allow" || stop.signal.aborted) return { answer: Promise.resolve(null) };
    const requestId = `${as.id}:start`;
    const answered = new Promise<string | null>((go) => this.asking.set(requestId, (yes, text) => go(yes ? null : `Blocked: the user said no.${text ? ` They said: ${text}` : ""} Go on without it, or ask what they want instead.`)));
    this.emit("event", { type: "approval.requested", requestId, tool: "Agent", input, blockedPath: null, cwd, helper: null });
    return { answer: answered };
  }

  /** Never rejects. Resolves with what the main agent reads of it. */
  private async work(child: Child, one: Awaited<ReturnType<MainSession["prepared"]>>, may: Promise<string | null>): Promise<string> {
    const { as, stop } = child;
    let end: { output: string; isError: boolean; stopped?: true };
    try {
      const no = await may;
      end = stop.signal.aborted ? { output: STOPPED, isError: false, stopped: true } : no !== null ? { output: no, isError: true } : await this.answerOf(child, one);
    } catch (err) {
      if (stop.signal.aborted) end = { output: STOPPED, isError: false, stopped: true };
      else {
        if (!(err instanceof ProviderStartError)) console.error(`agent ${as.name} of chat ${this.threadId} failed`, err);
        end = { output: `It did not work: ${err instanceof ProviderStartError ? err.failure.message : "it could not be started."}`, isError: true };
      }
    }
    const back = end.isError ? null : this.deps.back?.(this.threadId, as.call);
    this.tell(child, { type: "tool.done", toolUseId: as.call, ...end });
    return [`# ${as.title}: ${one.asked.description} (agentId ${as.id}, worked with ${whoAnswers(one.model)} ${one.model})`, end.output, back ?? ""].filter(Boolean).join("\n");
  }

  private async answerOf(child: Child, { asked, earlier, model, effort, skills }: Awaited<ReturnType<MainSession["prepared"]>>): Promise<{ output: string; isError: boolean; stopped?: true }> {
    const { as, stop } = child;
    const { copyOf: _, resumeAt: __, ...chat } = this.opts;
    const session = await this.provider.openSession({ ...chat, nativeSessionId: earlier?.session ?? randomUUID(), resume: earlier !== null, title: asked.description.slice(0, 100), model: { model, effort }, skills: { ...skills, mode: null, started: true, ...(this.opts.skills?.alone === undefined ? {} : { alone: this.opts.skills.alone }) }, as }, stop.signal);
    child.session = session;
    const turnId = randomUUID();
    let last = "";
    try {
      return await new Promise((done) => {
        const over = (output: string, isError = false) => done({ output, isError });
        const onStop = () => {
          done({ output: last === "" ? STOPPED : `${STOPPED} The last it said:\n${last}`, isError: false, stopped: true });
          void session.interrupt().catch(() => {});
        };
        session.on("exit", () => over(`It ended before it was done.${last === "" ? "" : ` The last it said:\n${last}`}`, true));
        session.on("event", (e) => {
          if (e.type === "message.done" && !e.parent && e.text.trim() !== "") last = e.text;
          if (e.type !== "turn.done") return this.passOn(child, e);
          this.count(child, e, earlier);
          if (e.status === "completed") over(last === "" ? "It is done and said nothing." : last);
          else if (e.status === "interrupted") onStop();
          else over(`It did not get to the end: ${e.failure?.message ?? "it said no reason."}${last === "" ? "" : `\nThe last it said:\n${last}`}`, true);
        });
        if (stop.signal.aborted) return onStop();
        stop.signal.addEventListener("abort", onStop, { once: true });
        session.send({ turnId, text: asked.prompt });
      });
    } finally {
      // Its conversation is kept by its program, so it can go on later.
      void session.close().catch((err: unknown) => console.error(`agent ${as.name} of chat ${this.threadId} could not be closed`, err));
    }
  }

  /** What it says and does, as something of the chat. */
  private passOn(child: Child, e: ProviderEvent): void {
    const { as, model } = child;
    const id = (own: string) => inChat(as, model, own);
    switch (e.type) {
      case "session.ready":
        return this.tell(child, { type: "helper.named", toolUseId: as.call, agentId: as.id, session: e.nativeSessionId });
      case "message.done":
        return this.tell(child, { ...e, itemId: `${as.id}:${e.itemId}`, parent: as.call });
      case "tool.started":
        // Its own list of steps would take the place of the chat's.
        if (/^(TodoWrite|Task(Create|Update|List|Get))$/.test(e.name)) return;
        return this.tell(child, { ...e, toolUseId: id(e.toolUseId), parent: as.call });
      case "tool.done":
        return this.tell(child, { ...e, toolUseId: id(e.toolUseId) });
      case "approval.requested":
        return this.tell(child, { ...e, requestId: `${as.id}:${e.requestId}`, helper: as.name });
      case "approval.closed":
        return this.tell(child, { ...e, requestId: `${as.id}:${e.requestId}` });
      default:
        // The rest is about a chat of its own.
        return;
    }
  }
  /** Not into a later answer. */
  private tell(child: Child, e: ProviderEvent): void {
    if (this.turn?.id === child.turn) this.emit("event", e);
  }

  private count(child: Child, { totalCostUsd, totalUsage }: Extract<ProviderEvent, { type: "turn.done" }>, earlier: Earlier | null): void {
    if (totalCostUsd === undefined && totalUsage === undefined) return;
    const { dollars, tokens } = since(totalCostUsd ?? 0, totalUsage ?? [], earlier);
    this.used = { dollars: this.used.dollars + dollars, tokens: summed([...this.used.tokens, ...tokens]) };
    this.tell(child, { type: "helper.cost", toolUseId: child.as.call, dollars, ...(tokens.length === 0 ? {} : { tokens }) });
  }
}

const COUNTS = ["input", "output", "cacheWritten", "cacheRead", "dollars"] as const;

function summed(all: readonly ModelTokens[]): ModelTokens[] {
  const by = new Map<string, ModelTokens>();
  for (const t of all) {
    const have = by.get(t.model);
    by.set(t.model, have ? { ...t, ...Object.fromEntries(COUNTS.map((k) => [k, have[k] + t[k]])) } : t);
  }
  return [...by.values()];
}

/** A program that goes on with a conversation counts from its start. When it is less than before, it began anew. */
function since(dollars: number, tokens: readonly ModelTokens[], earlier: Earlier | null): { dollars: number; tokens: ModelTokens[] } {
  if (earlier === null) return { dollars, tokens: [...tokens] };
  return {
    dollars: dollars >= earlier.dollars ? dollars - earlier.dollars : dollars,
    tokens: tokens.map((t) => {
      const was = earlier.tokens.find((o) => o.model === t.model);
      return was && COUNTS.every((k) => t[k] >= was[k]) ? { ...t, ...Object.fromEntries(COUNTS.map((k) => [k, t[k] - was[k]])) } : t;
    }),
  };
}
