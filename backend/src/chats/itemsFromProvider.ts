import { basename } from "node:path";
import { agentsText, freeName, fullName, nameFromWork } from "../../../shared/agentNames.ts";
import type { Attachment } from "../../../shared/work.ts";
import type { ModelTokens, ProviderEvent, ToolPicture } from "../providers/types.ts";
import type { RulesGiven } from "../rules/notes.ts";
import type { ItemInput } from "./store.ts";
import { COMMAND_MARK } from "../../../shared/states.ts";
import type { ApprovalChoice, ApprovalPayload, HelperPayload, QuestionPayload, ItemStatus, ItemType, RunErrorClass, TodoListPayload, ToolPayload } from "./types.ts";

/** Longer tool output is cut: a chat's snapshot carries every item. */
export const MAX_TOOL_OUTPUT = 256 * 1024;

/** A text item that is written while it streams. */
export interface TextTarget {
  id: string;
  threadId: string;
  runId: string;
  type: "assistant_message" | "reasoning";
  nativeId: string;
}

/** `again` = the how manieth card for the same request. */
/** What a helper does while one it started works. */
export const WAITS = "Waits for ";
const waitsText = (names: readonly string[]): string | null => (names.length === 0 ? null : WAITS + agentsText(names));

export const cardId = (runId: string, requestId: string, again: number) => `${runId}:approval:${requestId}${again === 0 ? "" : `:${again}`}`;

/** What to do with the timeline. `append` and `finish` go to the stream buffer, `save` straight to the store. */
export type ItemOp =
  | { op: "append"; target: TextTarget; text: string }
  /** No `text` = keep what was streamed. */
  | { op: "finish"; target: TextTarget; status: ItemStatus; text?: string }
  | { op: "save"; item: ItemInput & { id: string } };

/**
 * One run's ProviderEvents → timeline changes. No I/O. Item ids are `<runId>:<Claude's id>`, so the same
 * event always lands on the same item.
 */
export class ProviderItems {
  private readonly run: { id: string; threadId: string };
  private readonly openText = new Map<string, TextTarget>();
  private readonly openTools = new Map<string, ItemInput & { id: string }>();
  private readonly openApprovals = new Map<string, ItemInput & { id: string; payload: ApprovalPayload | QuestionPayload }>();

  private readonly helpers = new Map<string, ItemInput & { id: string; payload: HelperPayload }>();
  /** What the main agent wrote to one that works, until it is with that one. */
  private readonly messages = new Map<string, ItemInput & { id: string }>();
  private readonly titleOf: (helper: string) => string;
  private readonly pageOf: (path: string) => string | null;
  private readonly givenWith: (callId: string) => RulesGiven | null;
  /** Those the chat had before. */
  private readonly people: readonly (Pick<HelperPayload, "who" | "agentId" | "model"> & { task?: string })[];
  private readonly modelOf: (helper: string) => string | null;
  private readonly keepPicture: (picture: ToolPicture, name: string) => Attachment | null;
  private steps: TodoListPayload["todos"];
  private stepsShown = false;
  /** The main agent had its say and does nothing for now. */
  private rests = false;

  /** `steps` = the chat's list so far; Claude goes on with it. */
  constructor(run: { id: string; threadId: string }, { titleOf = (name) => name, pageOf = () => null, givenWith = () => null, modelOf = () => null, steps = [], people = [], keepPicture = () => null }: { titleOf?: (helper: string) => string; pageOf?: (path: string) => string | null; givenWith?: (callId: string) => RulesGiven | null; /** The model a helper of this name works with. */ modelOf?: (helper: string) => string | null; steps?: TodoListPayload["todos"]; /** Null = it can't be kept. */ keepPicture?: (picture: ToolPicture, name: string) => Attachment | null; people?: readonly (Pick<HelperPayload, "who" | "agentId" | "model"> & { task?: string })[] } = {}) {
    this.run = run;
    this.titleOf = titleOf;
    this.pageOf = pageOf;
    this.givenWith = givenWith;
    this.people = people;
    this.keepPicture = keepPicture;
    this.modelOf = modelOf;
    this.steps = steps.filter((s) => s.id !== undefined).map(({ id, text, status }) => ({ id: id!, text, status }));
  }

  /** The helpers the main agent only waits for now, by name. */
  waitsFor(): string[] {
    return this.rests ? [...this.working(null), ...this.beside()] : [];
  }
  /** Commands that go on beside it. */
  private beside(): string[] {
    return [...this.openTools.values()].flatMap(({ type, payload }) => {
      const { input } = (payload ?? {}) as Partial<ToolPayload>;
      return type === "command" && input?.run_in_background === true ? [COMMAND_MARK + String(input.description ?? input.command).slice(0, 120)] : [];
    });
  }
  private working(parent: string | null): string[] {
    const by = parent === null ? undefined : this.idOf(parent);
    return [...this.helpers.values()].filter((h) => h.status === "running" && h.parentItemId === by).map((h) => fullName(h.payload));
  }

  /** `about` = what the card of a request says; `again` = the how manieth card for the same request. */
  apply(e: ProviderEvent, about?: Partial<ApprovalPayload>, again = 0): ItemOp[] {
    if (e.type === "main.rests") this.rests = true;
    // A message that came too late wakes a helper without a word of the main agent.
    else if (e.type === "text.delta" || e.type === "thinking.delta" || ((e.type === "message.done" || e.type === "tool.started") && !e.parent && !(e.type === "tool.started" && "wakes" in e.input))) this.rests = false;
    switch (e.type) {
      case "text.delta":
      case "thinking.delta": {
        const target = this.target(e.itemId, e.type === "text.delta" ? "assistant_message" : "reasoning");
        this.openText.set(e.itemId, target);
        return [{ op: "append", target, text: e.text }];
      }
      case "message.done":
      case "thinking.done": {
        if (!this.openText.delete(e.itemId) && e.text === "") return [];
        if (e.type === "message.done" && e.parent) {
          const { id, threadId, runId, type, nativeId } = this.target(e.itemId, "assistant_message");
          return [{ op: "save", item: { id, threadId, runId, type, nativeId, status: "completed", parentItemId: this.idOf(e.parent), text: e.text, payload: {} } }];
        }
        return [{ op: "finish", target: this.target(e.itemId, e.type === "message.done" ? "assistant_message" : "reasoning"), status: "completed", text: e.text }];
      }
      case "item.abandoned": {
        const target = this.openText.get(e.itemId);
        if (!target) return [];
        this.openText.delete(e.itemId);
        return [{ op: "finish", target, status: "cancelled", text: "" }];
      }
      case "reply.flagged": {
        // A call that never ran is not left open.
        const calls = e.itemIds.flatMap((id) => this.openTools.get(id) ?? []);
        for (const id of e.itemIds) {
          this.openTools.delete(id);
          this.openText.delete(id);
        }
        return calls.map((item) => ({ op: "save", item: { ...item, status: "cancelled" } }));
      }
      case "tool.started": {
        const parent = e.parent ?? null;
        if (parent === null && isStepTool(e.name)) {
          this.stepCalls.set(e.toolUseId, e);
          return e.name === "TodoWrite" ? this.setSteps(todosOf(e.input)) : [];
        }
        if (HELPER_TOOLS.has(e.name)) {
          // It came too late, so it woke that one.
          this.messages.delete(e.toolUseId);
          const ops = this.helperStarted(e.toolUseId, e.input, parent);
          const by = parent === null ? undefined : this.helpers.get(parent);
          if (!by) return ops;
          by.payload = { ...by.payload, actions: by.payload.actions + 1, lastAction: waitsText(this.working(parent)) };
          return [{ op: "save", item: by }, ...ops];
        }
        const item = { ...this.toolItem(e.toolUseId, e.name, e.input), ...(parent === null ? {} : { parentItemId: this.idOf(parent) }) };
        // To whom, like the file of a change.
        if (e.name === MESSAGE) item.text = BUILT_IN_HELPERS[String(e.input.agent)] ?? this.titleOf(String(e.input.agent));
        this.openTools.set(e.toolUseId, item);
        const helper = parent === null ? undefined : this.helpers.get(parent);
        if (!helper) return [{ op: "save", item }];
        helper.payload = { ...helper.payload, actions: helper.payload.actions + 1, lastAction: doing(e.name, item.text ?? null) };
        return [{ op: "save", item: helper }, { op: "save", item }];
      }
      case "tool.done": {
        const step = this.stepCalls.get(e.toolUseId);
        if (step) {
          this.stepCalls.delete(e.toolUseId);
          return e.isError ? [] : this.stepDone(step, e);
        }
        const helper = this.helpers.get(e.toolUseId);
        if (helper) {
          helper.status = e.stopped ? "cancelled" : e.isError || NOT_WOKEN.test(e.output) ? "failed" : "completed";
          helper.payload = { ...helper.payload, lastAction: null, result: helperResult(e.output).slice(0, MAX_TOOL_OUTPUT), endedAt: now() };
          const by = [...this.helpers.values()].find((h) => h.id === helper.parentItemId && h.status === "running" && h.payload.lastAction?.startsWith(WAITS));
          if (!by) return [{ op: "save", item: helper }];
          by.payload = { ...by.payload, lastAction: waitsText(this.working(by.nativeId!)) };
          return [{ op: "save", item: helper }, { op: "save", item: by }];
        }
        const item = this.openTools.get(e.toolUseId);
        if (!item) return [];
        this.openTools.delete(e.toolUseId);
        const given = this.givenWith(e.toolUseId);
        if (given?.stopped && e.isError) {
          // Nothing went wrong and nobody refused it: the agent reads the rules first, then makes the change.
          const { tool, input } = item.payload as ToolPayload;
          return [{ op: "save", item: { ...item, type: "tool_call", status: "completed", text: null, payload: { tool: "Read", input: tool === "Bash" ? input : { file_path: input.file_path }, output: e.output.slice(0, MAX_TOOL_OUTPUT), truncated: false, page: given.titles.join(", ") } satisfies ToolPayload } }];
        }
        const { file_path: file } = (item.payload as ToolPayload).input;
        const pictures = (e.pictures ?? []).flatMap((p, i) => this.keepPicture(p, typeof file === "string" ? basename(file) : `Picture ${i + 1}`) ?? []);
        const payload = { ...(item.payload as ToolPayload), ...(given ? { rules: given.titles } : {}), ...(pictures.length === 0 ? {} : { pictures }), output: e.output.slice(0, MAX_TOOL_OUTPUT), truncated: e.output.length > MAX_TOOL_OUTPUT } satisfies ToolPayload;
        const done = { ...item, status: e.stopped ? ("cancelled" as const) : e.isError || (payload.tool === MESSAGE && NOT_WOKEN.test(e.output)) ? ("failed" as const) : ("completed" as const), payload };
        if (payload.tool === MESSAGE && done.status === "completed") this.messages.set(e.toolUseId, done);
        return [{ op: "save", item: done }];
      }
      case "message.arrived": {
        const item = this.messages.get(e.toolUseId);
        if (!item) return [];
        this.messages.delete(e.toolUseId);
        return [{ op: "save", item: { ...item, payload: { ...(item.payload as ToolPayload), arrived: true } } }];
      }
      case "helper.named": {
        const helper = this.helpers.get(e.toolUseId);
        if (!helper || (helper.payload.agentId === e.agentId && helper.payload.session === e.session)) return [];
        helper.payload = { ...helper.payload, agentId: e.agentId, ...(e.session === undefined ? {} : { session: e.session }) };
        return [{ op: "save", item: helper }];
      }
      case "helper.cost": {
        const helper = this.helpers.get(e.toolUseId);
        if (!helper) return [];
        helper.payload = { ...helper.payload, dollars: e.dollars, ...(e.tokens === undefined ? {} : { tokens: e.tokens }) };
        return [{ op: "save", item: helper }];
      }
      case "approval.requested": {
        const { requestId, tool, input, blockedPath } = e;
        const item = {
          id: cardId(this.run.id, requestId, again),
          threadId: this.run.threadId,
          runId: this.run.id,
          type: "approval_request" as const,
          status: "pending" as const,
          nativeId: requestId,
          text: toolKind(tool, input).text,
          payload: { tool, input, blockedPath, allowed: null, ...about } satisfies ApprovalPayload,
        };
        this.openApprovals.set(requestId, item);
        return [{ op: "save", item }];
      }
      case "approval.closed": {
        const item = this.openApprovals.get(e.requestId);
        if (!item) return [];
        this.openApprovals.delete(e.requestId);
        return [{ op: "save", item: { ...item, status: "cancelled" } }];
      }
      case "notice":
        return [{ op: "save", item: { id: `${this.run.id}:${e.id}`, threadId: this.run.threadId, runId: this.run.id, type: "notice", status: "completed", text: e.text, payload: {} } }];
      case "main.rests":
      case "tool.writing":
      case "session.ready":
      case "turn.done":
        return [];
    }
  }

  /** The card of an open request. */
  card(requestId: string): string | null {
    return this.openApprovals.get(requestId)?.id ?? null;
  }

  /** Claude, or a helper, asks something only the user knows. */
  question(requestId: string, payload: QuestionPayload): ItemOp[] {
    const item = { id: cardId(this.run.id, requestId, 0), threadId: this.run.threadId, runId: this.run.id, type: "user_input_request" as const, status: "pending" as const, nativeId: requestId, text: payload.questions.map((q) => q.question).join("\n"), payload };
    this.openApprovals.set(requestId, item);
    return [{ op: "save", item }];
  }

  questionAnswered(requestId: string, answers: Record<string, string[]>, text: string | null): ItemOp[] {
    const item = this.openApprovals.get(requestId);
    if (!item) return [];
    this.openApprovals.delete(requestId);
    return [{ op: "save", item: { ...item, status: "resolved", payload: { ...(item.payload as QuestionPayload), answers, text } } }];
  }

  /** The user said yes or no. */
  approvalAnswered(requestId: string, allowed: boolean, answer: ApprovalChoice): ItemOp[] {
    const item = this.openApprovals.get(requestId);
    if (!item) return [];
    this.openApprovals.delete(requestId);
    return [{ op: "save", item: { ...item, status: "resolved", payload: { ...item.payload, allowed, answer } } }];
  }

  private readonly stepCalls = new Map<string, { name: string; input: Record<string, unknown> }>();

  /** The step Claude works on now. */
  currentStep(): string | null {
    const step = this.steps.find((s) => s.status === "in_progress");
    return step ? (step.id ?? step.text) : null;
  }

  /** How many lines changed while this step was the current one. */
  stepLines(step: string, lines: number): ItemOp[] {
    const at = this.steps.find((s) => (s.id ?? s.text) === step);
    if (!at || at.lines === lines) return [];
    at.lines = lines;
    return this.saveSteps();
  }

  private setSteps(steps: TodoListPayload["todos"]): ItemOp[] {
    const lines = new Map(this.steps.map((s) => [s.text, s.lines]));
    this.steps = steps.map((s) => ({ ...s, ...(lines.get(s.text) === undefined ? {} : { lines: lines.get(s.text)! }) }));
    return this.saveSteps();
  }

  private stepDone({ name, input }: { name: string; input: Record<string, unknown> }, { output, data }: { output: string; data?: unknown }): ItemOp[] {
    if (name === "TaskCreate") {
      const id = (data as { task?: { id?: unknown } } | undefined)?.task?.id ?? /#(\w+)/.exec(output)?.[1];
      if (id === undefined || this.steps.some((s) => s.id === String(id))) return [];
      // A new list: what was finished before is not part of it.
      if (!this.stepsShown) this.steps = this.steps.filter((s) => s.status !== "completed");
      this.steps.push({ id: String(id), text: str(input.subject) ?? "", status: "pending" });
      return this.saveSteps();
    }
    if (name !== "TaskUpdate") return [];
    const at = this.steps.findIndex((s) => s.id === String(input.taskId));
    if (at === -1) return [];
    if (input.status === "deleted") this.steps.splice(at, 1);
    else {
      const { status } = input;
      this.steps[at] = { ...this.steps[at]!, ...(str(input.subject) === null ? {} : { text: String(input.subject) }), ...(status === "pending" || status === "in_progress" || status === "completed" ? { status } : {}) };
    }
    return this.saveSteps();
  }

  private saveSteps(): ItemOp[] {
    this.stepsShown = true;
    return [{ op: "save", item: { id: `${this.run.id}:steps`, threadId: this.run.threadId, runId: this.run.id, type: "todo_list", status: "completed", text: null, payload: { todos: this.steps.map((s) => ({ ...s })) } satisfies TodoListPayload } }];
  }

  private helperStarted(toolUseId: string, input: Record<string, unknown>, parent: string | null): ItemOp[] {
    const name = str(input.subagent_type) ?? "general-purpose";
    const woken = typeof input.wakes === "string";
    const said = str(input.description) ?? "";
    const { who: ofWork, task } = woken ? { who: "", task: said } : nameFromWork(said);
    const others = [...this.people, ...[...this.helpers.values()].map((h) => h.payload)];
    const before = woken ? others.findLast((p) => p.agentId === input.wakes) : undefined;
    // A start can name a model of its own.
    const model = before?.model ?? str(input.model) ?? this.modelOf(name);
    // One that got no name when it began gets it now, after what it began with.
    const its = woken ? nameFromWork(others.find((p) => p.agentId === input.wakes)?.task ?? said).who : ofWork;
    const who = before?.who ?? (its === "" ? undefined : freeName(its, new Set(others.flatMap((p) => p.who ?? []))));
    const item = {
      id: this.idOf(toolUseId),
      threadId: this.run.threadId,
      runId: this.run.id,
      type: "subagent" as const,
      status: "running" as ItemStatus,
      nativeId: toolUseId,
      ...(parent === null ? {} : { parentItemId: this.idOf(parent) }),
      text: task,
      payload: { name, title: BUILT_IN_HELPERS[name] ?? this.titleOf(name), ...(who === undefined ? {} : { who }), ...(model === null ? {} : { model }), task, prompt: str(input.prompt) ?? "", result: null, lastAction: null, actions: 0, dollars: null, ...(typeof input.wakes === "string" ? { agentId: input.wakes, woken: true as const } : {}) } satisfies HelperPayload as HelperPayload,
    };
    this.helpers.set(toolUseId, item);
    return [{ op: "save", item }];
  }

  private idOf(nativeId: string): string {
    return `${this.run.id}:${nativeId}`;
  }

  /** End everything the turn left unfinished. */
  closeOpen(status: ItemStatus): ItemOp[] {
    const ops: ItemOp[] = [
      ...[...this.helpers.values()].filter((h) => h.status === "running").map((item): ItemOp => ({ op: "save", item: { ...item, status, payload: { ...item.payload, lastAction: null, endedAt: now() } } })),
      ...[...this.openTools.values()].map((item): ItemOp => ({ op: "save", item: { ...item, status } })),
      ...[...this.openText.values()].map((target): ItemOp => ({ op: "finish", target, status })),
      ...[...this.openApprovals.values()].map((item): ItemOp => ({ op: "save", item: { ...item, status: "cancelled" } })),
    ];
    this.openApprovals.clear();
    this.openTools.clear();
    this.openText.clear();
    return ops;
  }

  private target(nativeId: string, type: TextTarget["type"]): TextTarget {
    return { id: `${this.run.id}:${nativeId}`, threadId: this.run.threadId, runId: this.run.id, type, nativeId };
  }

  private toolItem(toolUseId: string, tool: string, input: Record<string, unknown>): ItemInput & { id: string } {
    const { type, text } = toolKind(tool, input);
    const page = tool === "Read" && typeof input.file_path === "string" ? this.pageOf(input.file_path) : null;
    const payload: ToolPayload = { tool, input, output: null, truncated: false, ...(page === null ? {} : { page }) };
    return { id: `${this.run.id}:${toolUseId}`, threadId: this.run.threadId, runId: this.run.id, type, status: "running", nativeId: toolUseId, text, payload };
  }
}

const now = () => new Date().toISOString();
const HELPER_TOOLS = new Set(["Agent", "Task"]);
/** To a helper that works. To one that is done it is a start. */
export const MESSAGE = "SendMessage";
const BUILT_IN_HELPERS: Record<string, string> = { "general-purpose": "Helper", Explore: "Searcher", Plan: "Planner", claude: "Helper" };
const isStepTool = (name: string) => name === "TodoWrite" || name.startsWith("Task") && ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"].includes(name);

/** Claude Code adds notes for Claude at the end of what a helper says, or puts it into a frame with every line moved in. */
const helperResult = (output: string) => unframed(output).replace(/\n*(?:agentId: [\s\S]*|<usage>[\s\S]*<\/usage>\s*)$/, "").trim();

/** What waking one says before its answer, or when it did not work. */
const WOKEN = /^\s*\{"success":true[^\n]*\}\s*(?=\n)/;
const NOT_WOKEN = /^\s*\{"success":false/;

function unframed(given: string): string {
  const output = given.replace(WOKEN, "");
  const [frame] = /^\s*(?:<tools-used-before-summary>.*<\/tools-used-before-summary>\s*)?\[Subagent hand-back\][^\n]*\n/.exec(output) ?? [];
  return frame === undefined ? output : output.slice(frame.length).replace(/^ {2}/gm, "");
}

/** One line for a helper's row. */
export function doing(tool: string, text: string | null): string {
  const short = text === null ? "" : (text.split("\n")[0] ?? "").slice(0, 120);
  const name = short.split("/").at(-1) ?? "";
  switch (tool) {
    case "Bash":
      return `Runs ${short}`;
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return `Changes ${name}`;
    case "Agent":
    case "Task":
      return `Waits for a helper: ${short}`;
    case "Read":
      return "Reads a file";
    case "Grep":
    case "Glob":
      return "Searches the files";
    case "WebFetch":
    case "WebSearch":
      return "Looks on the web";
    case "Skill":
      return "Uses a skill";
    case "AskUserQuestion":
    case "mcp__user__ask":
      return "Asks you something";
    case "SendMessage":
      return "Writes to another agent";
    case "mcp__user__ask_main":
      return "Asks the main agent something";
    case "mcp__user__start_agents":
      return "Starts other agents";
    case "mcp__user__add_folder":
      return "Adds a folder to this chat";
    case "mcp__user__connections":
      return "Looks up which repos use it";
    case "mcp__user__chat_notes":
      return "Looks up what was decided";
    case "mcp__user__memory":
      return "Uses what is remembered";
    case "mcp__user__code_map":
      return "Looks at the code map";
    case "mcp__user__problems":
      return "Checks the code for problems";
    case "mcp__user__get_repo":
      return "Gets the code of another repo";
    case "mcp__user__start_program":
      return "Starts a program";
    case "mcp__user__program":
      return "Looks at a program";
    case "mcp__user__later":
      return "Plans when to look again";
    case "mcp__user__app_look":
      return "Looks something up in the app";
    case "mcp__user__app_do":
      return "Prepares something for you";
    case "mcp__user__servers":
      return "Works with a server or cluster";
    case "mcp__user__workflows":
      return "Runs or looks at workflows";
    case "mcp__user__look":
      return "Looks at the page";
    case "mcp__user__use_page":
      return "Tries the page";
    case "mcp__Artifacts__create":
    case "mcp__Artifacts__update":
      return "Makes an artifact";
    case "mcp__Artifacts__read":
    case "mcp__Artifacts__list":
      return "Looks at artifacts";
    case "mcp__Notes__add":
      return "Writes a note for the next agent";
    case "mcp__jira__ticket":
    case "mcp__jira__my_tickets":
      return "Looks in Jira";
    default:
      return "Uses a tool";
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** `text` is the one line worth showing or searching: the command, or the file. */
function toolKind(tool: string, input: Record<string, unknown>): { type: ItemType; text: string | null } {
  switch (tool) {
    case "Bash":
      return { type: "command", text: str(input.command) };
    case "Edit":
    case "Write":
    case "NotebookEdit":
      return { type: "file_change", text: str(input.file_path) ?? str(input.notebook_path) };
    default:
      return { type: "tool_call", text: null };
  }
}

function todosOf(input: Record<string, unknown>): TodoListPayload["todos"] {
  if (!Array.isArray(input.todos)) return [];
  return input.todos.map((t: { content?: unknown; status?: unknown }) => ({
    text: str(t.content) ?? "",
    status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending",
  }));
}

export interface RunEnd {
  status: "completed" | "interrupted" | "failed";
  errorClass: RunErrorClass | null;
  errorText: string | null;
  usageLimitResetAt: string | null;
  totalCostUsd?: number;
  totalUsage?: ModelTokens[];
}

export function runEnd(e: Extract<ProviderEvent, { type: "turn.done" }>): RunEnd {
  return { status: e.status, errorClass: e.failure?.kind ?? null, errorText: e.failure?.message ?? null, usageLimitResetAt: e.failure?.resetAt ?? null, ...(e.totalCostUsd === undefined ? {} : { totalCostUsd: e.totalCostUsd }), ...(e.totalUsage === undefined ? {} : { totalUsage: e.totalUsage }) };
}
