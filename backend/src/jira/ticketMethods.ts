import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { RepoName } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { type Jira, toAppError } from "./jira.ts";
import type { Tickets } from "./tickets.ts";
import type { JiraTicketFull } from "./types.ts";

/** Boards, tickets and the chats about them. Writing in Jira is only ever a click of the user on the page. */
export function registerTicketMethods(registry: MethodRegistry, { jira, tickets, repoFor, hasChat, fileOf }: { /** A file of the folders a chat works in. */ fileOf: (threadId: string, path: string) => Buffer; jira: Jira; tickets: Tickets; /** The repo a ticket most likely is about. */ repoFor: (t: JiraTicketFull) => Promise<RepoName | null>; hasChat: (threadId: string) => boolean }): void {
  registry.register("jira.board", (params) => {
    const { board } = fields(params);
    if (!Number.isInteger(board)) throw reload();
    return tickets.board(board as number);
  });
  registry.register("jira.find", async (params) => ({ tickets: await tickets.find(textOf(fields(params).text, 300)) }));
  registry.register("jira.ticket", async (params) => {
    const ticket = await tickets.read(textOf(fields(params).key));
    const [comments, steps, repo] = await Promise.all([jira.comments(ticket.key), jira.nextStates(ticket.key), repoFor(ticket)]).catch(toAppError);
    return { ticket, comments, steps, repo, chats: tickets.chatsOf([ticket.key]).get(ticket.key) ?? [] };
  });
  registry.register("jira.move", async (params) => {
    const { key, step } = fields(params);
    await jira.move(textOf(key), textOf(step)).catch(toAppError);
    await tickets.wrote(textOf(key));
    return {};
  });
  registry.register("jira.comment", async (params) => {
    const { key, text } = fields(params);
    await jira.comment(textOf(key), textOf(text, 30_000)).catch(toAppError);
    await tickets.wrote(textOf(key));
    return {};
  });
  const fileFor = (params: unknown) => {
    const path = textOf(fields(params).path, 4_000);
    const bytes = fileOf(chatOf(params), path);
    return { name: basename(path), bytes, hash: createHash("sha256").update(bytes).digest("hex") };
  };
  registry.register("jira.attachable", (params) => {
    const { name, bytes, hash } = fileFor(params);
    return { name, size: bytes.length, hash };
  });
  registry.register("jira.attach", async (params) => {
    const key = textOf(fields(params).key);
    const { name, bytes, hash } = fileFor(params);
    if (hash !== textOf(fields(params).hash)) throw new AppError("conflict", `${name} changed since it was shown, so it was not sent. Ask for it again.`);
    await jira.attach(key, { name, bytes }).catch(toAppError);
    await tickets.wrote(key);
    return {};
  });
  const chatOf = (params: unknown) => {
    const threadId = textOf(fields(params).threadId);
    if (!hasChat(threadId)) throw new AppError("not_found", "This chat is not there any more.");
    return threadId;
  };
  registry.register("ticket.of", (params) => ({ ticket: tickets.of(chatOf(params)) }));
  registry.register("ticket.link", async (params) => {
    const threadId = chatOf(params);
    const { key } = fields(params);
    if (key === null) tickets.unlink(threadId);
    else await tickets.link(threadId, textOf(key));
    return { ticket: tickets.of(threadId) };
  });
  registry.register("ticket.chats", () => ({ chats: tickets.chats() }));
  registry.onlyPage("jira.attach", "jira.move", "jira.comment", "ticket.link");
}
