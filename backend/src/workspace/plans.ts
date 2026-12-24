import { looksOnly } from "../../../shared/modes.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { providerOf, whoAnswers } from "../../../shared/providers.ts";
import { type Plan, planOnly, type Plans, type PlanSaved, type PlanVersion, planText, readPlan } from "../../../shared/plan.ts";
import type { ItemOp } from "../chats/itemsFromProvider.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Item, Run } from "../chats/types.ts";
import type { Snapshots } from "../git/snapshots.ts";
import type { Decisions } from "../inbox/decisions.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { waitsForAnswer } from "../runs/asks.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { Chats } from "./chats.ts";
import { ADD_FOLDER } from "./folders.ts";

/** What is kept of a version, on an item of the chat. */
interface Kept extends Plan {
  version: number;
  by: PlanVersion["by"];
  state: PlanVersion["state"];
  /** How the files were when Claude wrote it. Null = not known. */
  base: string | null;
  /** Claude does not know this yet: the user's own version, or that the user said no. */
  untold: boolean;
  /** How often its start was taken back, while it waited behind another answer. */
  takenBack?: number;
}
type PlanItem = Item<Kept>;

const PROBLEMS = {
  title: "Give the plan a title.",
  steps: "A plan needs at least one step.",
  step: "One of the steps has no title. Write one, or remove the step.",
  long: "This is too long. At most 40 steps and 80 lines in each part, and one line for each title and file.",
  file: "Files are named from the top folder of the repo, like src/reports/csv.ts.",
};
const NEWER = "There is a newer version of the plan. Look at it first.";
const RUNNING = "Coding has started from this plan. Tell Claude in the chat what should be different.";
const keyOf = (itemId: string) => `plan:${itemId}`;

/** The plans of a chat: each version is kept, and one of them at most waits for the user. */
export class PlanBook {
  private readonly deps: { store: ChatStore; chats: Chats; decisions: Decisions; changes: Changes; snapshots: Snapshots; runs: () => RunManager };

  constructor(deps: PlanBook["deps"]) {
    this.deps = deps;
    deps.decisions.handle("plan", async (d, answer) => {
      const { itemId } = d.details;
      const threadId = d.threadId!;
      if (answer.choice === "start") return this.start(threadId, itemId);
      if (answer.choice === "no") return this.refuse(threadId, itemId);
      if (!answer.text) throw new AppError("bad_request", "Write what should be different, then send it.");
      await this.say(threadId, `plan-change:${d.id}`, answer.text);
    });
  }

  async get(threadId: string): Promise<Plans> {
    const { store, snapshots } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const all = this.items(threadId);
    const last = all.at(-1);
    let moved: Plans["moved"] = null;
    if (last && last.payload.base !== null && thread.worktreePath !== null && (last.payload.state === "open" || last.payload.state === "refused")) moved = this.sorted(last.payload, await snapshots.changedSince(thread.worktreePath, last.payload.base));
    return { versions: all.map(({ id, createdAt, payload }) => ({ ...planOnly(payload), itemId: id, version: payload.version, by: payload.by, state: payload.state, createdAt })), moved };
  }

  /** As it is now, with every change of the user. */
  newest(threadId: string): Kept | null {
    return this.items(threadId).at(-1)?.payload ?? null;
  }

  // ---------- the user ----------

  save(threadId: string, commandId: string, itemId: string, given: unknown, over: boolean): PlanSaved {
    const { store } = this.deps;
    const id = `plan:${threadId}:${commandId}`;
    const twice = store.getItem(id) as PlanItem | null;
    if (twice) return { state: "saved", version: twice.payload.version };
    const read = readPlan(given);
    if ("problem" in read) throw new AppError("bad_request", PROBLEMS[read.problem]);
    const last = this.latest(threadId);
    if (last.id !== itemId && !over) return { state: "newer" };
    if (last.payload.state === "started" && !over) throw new AppError("conflict", RUNNING);
    const version = last.payload.version + 1;
    this.put(threadId, { op: "save", item: { id, threadId, runId: (store.getSnapshot(threadId)?.runs.findLast((r) => r.status !== "queued" && r.status !== "cancelled")?.id ?? last.runId)!, type: "proposed_plan", status: "completed", text: read.plan.title, payload: { ...read.plan, version, by: "you", state: "open", base: last.payload.base, untold: true } satisfies Kept } });
    return { state: "saved", version };
  }

  /** Asked twice, or in two tabs, it is one message. */
  async start(threadId: string, itemId: string): Promise<void> {
    const { store, chats, runs, decisions } = this.deps;
    const last = this.latest(threadId);
    if (last.id !== itemId) throw new AppError("conflict", NEWER);
    if (last.payload.state === "started") return;
    if (runs().asking(threadId)) throw new AppError("conflict", waitsForAnswer(store.getThread(threadId)?.model));
    const { mode, agentType, model, projectId, partOf } = store.getThread(threadId)!;
    if (providerOf(model) !== "claude") throw new AppError("conflict", `A plan is carried out by Claude, step by step. Pick a Claude model for this chat, then start it. Or write to ${whoAnswers(model)} what it should do.`);
    if (projectId === WITHOUT_REPO && partOf === null) throw new AppError("conflict", "This chat has no repo yet. Connect the repo where the work should be done, then start the plan.");
    // On Auto it goes on by itself.
    if (mode !== "auto") chats.set(threadId, "auto", agentType);
    try {
      await runs().dispatch({ commandId: `plan-start:${itemId}:${last.payload.takenBack ?? 0}`, threadId, text: "Start coding from the plan.", plan: { itemId, version: last.payload.version } });
    } catch (err) {
      if (mode !== null) chats.set(threadId, mode, agentType);
      throw err;
    }
    this.mark(last, { state: "started", untold: false });
    decisions.answered(keyOf(itemId), { choice: "start" });
    this.badge(threadId, false);
  }

  refuse(threadId: string, itemId: string): void {
    const last = this.latest(threadId);
    if (last.id !== itemId) throw new AppError("conflict", NEWER);
    if (last.payload.state === "started") throw new AppError("conflict", "Coding has started from this plan. Press Stop to stop it.");
    if (last.payload.state === "refused") return;
    this.mark(last, { state: "refused", untold: true });
    this.deps.decisions.answered(keyOf(itemId), { choice: "no" });
    this.badge(threadId, false);
  }

  /** Claude looks again, because files changed since. */
  async check(threadId: string, itemId: string): Promise<void> {
    const { moved } = await this.get(threadId);
    if (this.latest(threadId).id !== itemId) throw new AppError("conflict", NEWER);
    const names = moved?.files.slice(0, 40).map((f) => JSON.stringify(f)).join(", ");
    await this.say(threadId, `plan-check:${itemId}:${this.deps.store.latestOfType(threadId, "user_message")?.id ?? ""}`, `Files changed since you wrote the plan${names ? `: ${names}` : ""}. Look whether it still fits, and write it new if not.`);
  }

  /** The message that waited was removed; if it was the start of a plan, that waits for the user again. */
  back(threadId: string, runId: string): void {
    const { store } = this.deps;
    const run = store.getRun(runId);
    const started = ((run && store.getItem(run.userItemId))?.payload as { plan?: { itemId: string } } | null)?.plan;
    const last = started && this.items(threadId).at(-1);
    if (!last || last.id !== started.itemId || last.payload.state !== "started") return;
    this.mark(last, { state: "open", takenBack: (last.payload.takenBack ?? 0) + 1 });
    this.badge(threadId, true);
  }

  // ---------- the answer in progress ----------

  /** The chat goes on in another way, so nobody has to say anything about the plan. */
  began(run: Run, /** It said that it changes something now. */ works = false): void {
    const last = this.items(run.threadId).at(-1);
    if (!last || last.payload.state !== "open" || looksOnly(run.mode) || !works) return;
    this.deps.decisions.close(keyOf(last.id), "The chat went on without this plan.");
    this.badge(run.threadId, false);
  }

  /** In front of the message: the plan to carry out, or what Claude does not know about it yet. */
  async note(run: Run, start: { itemId: string } | undefined, folder: string): Promise<string | null> {
    if (start) {
      const item = this.items(run.threadId).find((i) => i.id === start.itemId);
      if (!item) return null;
      const moved = item.payload.base === null ? null : this.sorted(item.payload, await this.deps.snapshots.changedSince(folder, item.payload.base));
      const since = !moved || moved.files.length === 0 ? "" : `\n\nThese files changed since it was written, so read them before you change them: ${moved.files.slice(0, 40).map((f) => JSON.stringify(f)).join(", ")}.`;
      const elsewhere = [...new Set(item.payload.steps.flatMap((s) => s.repo || []))];
      return `The user read this plan and started it. Carry it out, step by step, and keep your list of steps up to date with it. Each step goes to the agent it names, a small one too: that is what the user read.${elsewhere.length === 0 ? "" : ` What is to be done in ${elsewhere.join(" and ")} is done there: put the repo on the list with ${ADD_FOLDER}, and give the path it answers with to whoever does the step.`} Helpers don't see the plan: tell the one that builds a step to read it with chat_notes ("step 2"), the one that tests to read "tests", and the reviewer to read "plan". If something turns out different from the plan, say so.\n\n<plan>\n${planText(item.payload)}\n</plan>${since}`;
    }
    const last = this.items(run.threadId).at(-1);
    if (!last?.payload.untold) return null;
    this.mark(last, { untold: false });
    if (last.payload.state === "refused") return "<note>The user said no to the last plan. Don't carry it out.</note>";
    return `<note>The user changed the plan. This is how it is now; go on from it:\n${planText(last.payload)}\n</note>`;
  }

  /** Claude showed a plan. Null = there was nothing in it, and Claude was told. */
  proposed(run: Run, callId: string, input: unknown, folder: string): void {
    const read = readPlan(input, folder);
    if ("problem" in read) return;
    const { store } = this.deps;
    const id = `${run.id}:${callId}`;
    if (store.getItem(id)) return;
    const version = (this.items(run.threadId).at(-1)?.payload.version ?? 0) + 1;
    this.put(run.threadId, { op: "save", item: { id, threadId: run.threadId, runId: run.id, type: "proposed_plan", status: "completed", nativeId: callId, text: read.plan.title, payload: { ...read.plan, version, by: "claude", state: "open", base: store.getRun(run.id)?.checkpointBefore ?? null, untold: false } satisfies Kept } });
  }

  // ----------

  private put(threadId: string, { item }: Extract<ItemOp, { op: "save" }>): void {
    const { store, decisions } = this.deps;
    for (const old of this.items(threadId)) {
      if (old.payload.state === "open" || old.payload.state === "refused") this.mark(old, { state: "replaced", untold: false });
      decisions.close(keyOf(old.id), "There is a newer version of the plan.");
    }
    store.upsertItem(item);
    const plan = item.payload as Kept;
    decisions.open({
      kind: "plan",
      key: keyOf(item.id),
      threadId,
      title: plan.title,
      details: { itemId: item.id, problem: plan.summary || null, steps: plan.steps.map((s) => s.title), files: new Set(plan.steps.flatMap((s) => s.files.map((f) => f.path))).size, minutes: null, dollars: null },
    });
    this.badge(threadId, true);
    this.deps.changes.tell("plans");
  }

  private async say(threadId: string, commandId: string, text: string): Promise<void> {
    const { store, chats, runs } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (runs().asking(threadId)) throw new AppError("conflict", waitsForAnswer(thread.model));
    if (thread.mode !== "auto") chats.set(threadId, "plan", thread.agentType);
    await runs().dispatch({ commandId, threadId, text });
  }

  private items(threadId: string): PlanItem[] {
    return (this.deps.store.allOfType(threadId, "proposed_plan") as PlanItem[]).map((i) => ({ ...i, payload: { ...i.payload, ...planOnly(i.payload) } })).sort((a, b) => a.payload.version - b.payload.version);
  }

  private latest(threadId: string): PlanItem {
    const last = this.items(threadId).at(-1);
    if (!last) throw new AppError("not_found", "This plan is no longer there. Reload the page.");
    return last;
  }

  private mark(item: PlanItem, patch: Partial<Kept>): void {
    this.deps.store.upsertItem({ id: item.id, threadId: item.threadId, runId: item.runId!, type: item.type, status: item.status, payload: { ...item.payload, ...patch } });
    this.deps.changes.tell("plans");
  }

  /** Beside the chat in the left bar. A question that waits stands before it. */
  private badge(threadId: string, on: boolean): void {
    const { store } = this.deps;
    const now = store.getThread(threadId)?.badge ?? null;
    if (on ? now !== "question" : now === "plan") store.setBadge(threadId, on ? "plan" : null);
  }

  /** Those the plan is about first. */
  private sorted(plan: Plan, changed: string[] | null): Plans["moved"] {
    if (changed === null) return null;
    const mine = new Set(plan.steps.flatMap((s) => (s.repo === "" ? s.files.map((f) => f.path) : [])));
    const inPlan = changed.filter((f) => mine.has(f));
    return { files: [...inPlan, ...changed.filter((f) => !mine.has(f))].slice(0, 200), inPlan: inPlan.length };
  }
}
