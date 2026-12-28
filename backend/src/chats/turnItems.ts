import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { MessageMapper } from "../providers/claude/mapMessages.ts";
import { answerId, sideRows, type HelperFiles, type Turn } from "../providers/claude/sessions/read.ts";
import { blocksOf, isStop, queuedPrompt, type SessionRow } from "../providers/claude/sessions/rows.ts";
import { questionsOf } from "../tools/questions.ts";
import { ProviderItems, type ItemOp } from "./itemsFromProvider.ts";
import type { HelperPayload, ItemStatus, ItemType, QuestionPayload } from "./types.ts";

const SHORTENED = "The chat got long here, so Claude went on with a short version of what came before.";
const CUT = "This answer is very long. Its beginning is not shown here, but Claude still knows it.";
const STARTED_BESIDE = /^Async agent launched/;
const DEPTH = 3;

/** One entry of the timeline with the times it had. */
export interface TurnItem {
  id: string;
  type: ItemType;
  status: ItemStatus;
  nativeId: string | null;
  parentItemId: string | null;
  text: string | null;
  payload: unknown;
  createdAt: string;
  updatedAt: string;
}

/** A turn that was read from Claude Code's file, as the timeline shows an answer of ours. The ids are the same each time. */
export async function turnItems(turn: Turn, run: { id: string; threadId: string }, helpers: HelperFiles): Promise<TurnItem[]> {
  const mapper = new MessageMapper();
  mapper.startTurn(run.id);
  const items = new ProviderItems(run);
  const out = new Map<string, TurnItem>();
  let at = turn.at;
  const put = (id: string, now: Omit<TurnItem, "id" | "createdAt" | "updatedAt">) => {
    // The time a helper ended is taken from the clock; here it was long ago.
    const payload = now.type === "subagent" && (now.payload as HelperPayload).endedAt !== undefined ? { ...(now.payload as HelperPayload), endedAt: at } : now.payload;
    out.set(id, { id, ...now, payload, createdAt: out.get(id)?.createdAt ?? at, updatedAt: at });
  };
  const write = (ops: ItemOp[]) => {
    for (const op of ops) {
      if (op.op === "save") put(op.item.id, { type: op.item.type, status: op.item.status, nativeId: op.item.nativeId ?? null, parentItemId: op.item.parentItemId ?? null, text: op.item.text ?? null, payload: op.item.payload });
      else if (op.op === "finish") put(op.target.id, { type: op.target.type, status: op.status, nativeId: op.target.nativeId, parentItemId: null, text: op.text ?? null, payload: {} });
    }
  };
  const notice = (id: string, text: string) => put(`${run.id}:${id}`, { type: "notice", status: "completed", nativeId: null, parentItemId: null, text, payload: {} });
  /** Questions of Claude, until their answer comes. */
  const asked = new Map<string, QuestionPayload>();

  const answers = new Map<string, string | null>();
  for (const row of turn.rows) for (const b of blocksOf(row.message?.content)) if (b.type === "tool_result" && b.tool_use_id) answers.set(b.tool_use_id, (row.toolUseResult as { agentId?: string } | undefined)?.agentId ?? /agentId: (\w+)/.exec(textOf(b.content))?.[1] ?? null);

  const take = async (row: SessionRow, parent: string | null, depth: number): Promise<void> => {
    if (row.timestamp) at = row.timestamp;
    if (row.type === "assistant") {
      for (const block of blocksOf(row.message?.content)) {
        const { id = "", name = "" } = block;
        const input = (typeof block.input === "object" && block.input !== null ? block.input : {}) as Record<string, unknown>;
        const questions = block.type === "tool_use" && parent === null && (name === "AskUserQuestion" || name === "mcp__user__ask") ? questionsOf(name, input) : null;
        if (questions?.length) {
          const payload: QuestionPayload = { questions, helper: null, decisionId: "", answers: null, text: null };
          asked.set(id, payload);
          write(items.question(id, payload));
          continue;
        }
        if (block.type === "tool_use" && parent === null && name === "ExitPlanMode" && typeof input.plan === "string" && input.plan.trim() !== "") {
          put(`${run.id}:${id}`, { type: "assistant_message", status: "completed", nativeId: id, parentItemId: null, text: input.plan, payload: {} });
          continue;
        }
        send({ type: "assistant", message: { ...row.message, id: answerId(row), content: [block] } }, parent);
        if (block.type !== "tool_use" || (name !== "Agent" && name !== "Task") || depth >= DEPTH) continue;
        const own = await helpers.of(id, answers.get(id) ?? null);
        const rows = own.length > 0 ? own : sideRows(turn.rows, String(input.prompt ?? ""));
        const before = at;
        // The first one is what it was told; its row says that already.
        for (const r of rows.slice(1)) await take(r, id, depth + 1);
        said.set(id, rows.findLast((r) => r.type === "assistant" && blocksOf(r.message?.content).some((b) => b.type === "text")));
        at = before;
      }
      return;
    }
    if (row.type !== "user") return;
    for (const block of blocksOf(row.message?.content)) {
      if (block.type !== "tool_result" || !block.tool_use_id) continue;
      const question = asked.get(block.tool_use_id);
      if (question) {
        const given = (row.toolUseResult as { answers?: Record<string, unknown> } | undefined)?.answers ?? {};
        asked.delete(block.tool_use_id);
        if (block.is_error !== true) write(items.questionAnswered(block.tool_use_id, Object.fromEntries(question.questions.flatMap((q) => (given[q.question] === undefined ? [] : [[q.id, [String(given[q.question])]]]))), Object.keys(given).length > 0 ? null : textOf(block.content)));
        continue;
      }
      // One that works beside only says that it began; its answer is the last thing it said.
      const last = STARTED_BESIDE.test(textOf(block.content)) ? said.get(block.tool_use_id) : undefined;
      send({ type: "user", message: { role: "user", content: [last ? { ...block, content: blocksOf(last.message?.content).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n\n") } : block] }, tool_use_result: row.toolUseResult }, parent);
    }
  };
  /** The last words of each helper. */
  const said = new Map<string, SessionRow | undefined>();
  const send = (message: Record<string, unknown>, parent: string | null) => {
    for (const e of mapper.map({ ...message, parent_tool_use_id: parent, user_message_uuid: run.id } as unknown as SDKMessage)) write(items.apply(e));
  };

  if (turn.cut) notice("cut", CUT);
  for (const row of turn.rows) {
    if (row.isSidechain === true || isStop(row)) continue;
    if (row.timestamp) at = row.timestamp;
    const queued = queuedPrompt(row);
    if (queued !== null) put(`${run.id}:${row.uuid}`, { type: "user_message", status: "completed", nativeId: row.uuid ?? null, parentItemId: null, text: queued, payload: { text: queued, attachments: [] } });
    else if (row.subtype === "compact_boundary") notice(`shortened-${row.uuid}`, SHORTENED);
    else if (row.isCompactSummary !== true) await take(row, null, 0);
  }
  at = turn.endedAt;
  write(items.closeOpen(turn.stopped ? "cancelled" : "completed"));
  return [...out.values()];
}

const textOf = (content: unknown): string => blocksOf(content).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
