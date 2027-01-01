import { AppError } from "../lib/errors.ts";
import { loopOf, loopProblem } from "../../../shared/commands.ts";
import type { Laters } from "../later/laters.ts";
import type { Tickets } from "../jira/tickets.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Work } from "../workspace/work.ts";
import type { RunManager } from "./RunManager.ts";

const BAD_SEND_MESSAGE = "The message could not be sent. Reload the page and send it again.";
const BAD_REQUEST_MESSAGE = "That did not work. Reload the page and try again.";

/** What the app can ask about runs. */
export function registerRunMethods(registry: MethodRegistry, runs: RunManager, { attachments, asks, comments, plans }: Pick<Work, "attachments" | "asks" | "comments" | "plans">, tickets?: Pick<Tickets, "fromMessage">, laters?: Pick<Laters, "loop">): void {
  registry.register("thread.send", async (params) => {
    const { commandId, threadId, text, attachments: files = [], comments: notes = [], picked = {} } = (params ?? {}) as Record<string, unknown>;
    // An empty text is the user's mistake and gets its own message from the store; the rest is the app's.
    if (typeof commandId !== "string" || commandId === "" || commandId.length > 200 || typeof threadId !== "string" || typeof text !== "string" || !Array.isArray(files) || !files.every((f) => typeof f === "string") || !Array.isArray(notes) || !notes.every((c) => typeof c === "string")) {
      throw new AppError("bad_request", BAD_SEND_MESSAGE);
    }
    const wrong = loopProblem(loopOf(text));
    if (wrong !== null) throw new AppError("bad_request", wrong);
    const sendOn = async (message: { commandId: string; text: string }) => {
      const result = await runs.dispatch({ ...message, threadId, attachments: attachments.claim(files as string[], threadId), comments: comments.take(threadId, notes as string[]) });
      comments.sent(notes as string[], result.runId);
      return result;
    };
    const more = files.length + notes.length > 0;
    const question = runs.asking(threadId);
    const again = asks.wasReply(commandId);
    if (again || (question && (text.trim() !== "" || more))) {
      const words = [text.trim(), more ? "(More belongs to this answer. It comes with my next message.)" : ""].filter(Boolean).join("\n\n");
      if (!again) await asks.replyTo(question!.payload.decisionId, { answers: picked as Record<string, string[]>, text: words }, commandId);
      // Files can't go into an answer.
      if (more) await sendOn({ commandId: `${commandId}:more`, text: "This belongs to my answer." });
      return { kind: "answered" };
    }
    // "Do APP-133 too": the chat is about that ticket from here on, unless it has one.
    await tickets?.fromMessage(threadId, text);
    const sent = await sendOn({ commandId, text });
    laters?.loop(threadId, commandId, text);
    return sent;
  });
  registry.register("thread.stop", async (params) => {
    const { threadId } = (params ?? {}) as Record<string, unknown>;
    if (typeof threadId !== "string") throw new AppError("bad_request", BAD_REQUEST_MESSAGE);
    await runs.stop(threadId);
    return {};
  });
  registry.register("command.stop", async (params) => {
    const { threadId, itemId } = (params ?? {}) as Record<string, unknown>;
    if (typeof threadId !== "string" || typeof itemId !== "string") throw new AppError("bad_request", BAD_REQUEST_MESSAGE);
    // The item's id in the chat is the tool_use_id Claude Code knows the command by.
    const ok = await runs.stopBackground(threadId, itemId);
    return { stopped: ok };
  });
  registry.register("commands.beside", () => ({ commands: runs.backgroundCommands() }));
  const ids = (params: unknown, ...names: string[]): string[] =>
    names.map((name) => {
      const value = ((params ?? {}) as Record<string, unknown>)[name];
      if (typeof value !== "string" || value === "" || value.length > 200) throw new AppError("bad_request", BAD_REQUEST_MESSAGE);
      return value;
    });
  registry.register("waiting.change", async (params) => {
    const [threadId, runId] = ids(params, "threadId", "runId") as [string, string];
    const { text } = params as { text?: unknown };
    if (typeof text !== "string") throw new AppError("bad_request", BAD_REQUEST_MESSAGE);
    await runs.changeWaiting(threadId, runId, text);
    return {};
  });
  registry.register("waiting.remove", async (params) => {
    const [threadId, runId] = ids(params, "threadId", "runId") as [string, string];
    await runs.changeWaiting(threadId, runId, null);
    comments.back(runId);
    plans.back(threadId, runId);
    return {};
  });
  registry.register("waiting.why", (params) => runs.waitsFor(ids(params, "threadId")[0]!));
  registry.register("waiting.now", async (params) => {
    const [threadId, runId] = ids(params, "threadId", "runId") as [string, string];
    await runs.sendWaitingNow(threadId, runId);
    return {};
  });
  registry.register("allowances.list", (params) => ({ allowances: asks.list(ids(params, "threadId")[0]!) }));
  registry.register("allowances.remove", (params) => {
    const { id } = (params ?? {}) as { id?: unknown };
    if (!Number.isInteger(id)) throw new AppError("bad_request", BAD_REQUEST_MESSAGE);
    asks.takeBack(ids(params, "threadId")[0]!, id as number);
    return {};
  });
}
