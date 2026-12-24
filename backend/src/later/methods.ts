import type { Attachments } from "../chats/attachments.ts";
import type { LineComments } from "../chats/comments.ts";
import { AppError } from "../lib/errors.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Laters } from "./laters.ts";
import { nameFrom, type Running } from "./running.ts";

/** Sent later is decided now, so only by the page. */
export function registerLaterMethods(registry: MethodRegistry, laters: Laters, running: Running, { attachments, comments }: { attachments: Pick<Attachments, "claim">; comments: LineComments }): void {
  const id = (v: unknown) => textOf(v, 200);
  const ids = (v: unknown): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw reload();
    return v as string[];
  };
  const both = (p: unknown) => [id(fields(p).threadId), id(fields(p).id)] as const;
  const words = (v: unknown): string => {
    if (typeof v !== "string") throw reload();
    return v;
  };
  registry.register("later.list", (p) => ({ rows: laters.list(id(fields(p).threadId)) }));
  registry.register(
    "later.add",
    (p) => {
      const { commandId, threadId: chat, text, attachments: files, comments: notes, when } = fields(p);
      const [key, threadId] = [id(commandId), id(chat)];
      laters.add({ id: key, threadId, by: "you", text: words(text), attachments: attachments.claim(ids(files), threadId), comments: comments.take(threadId, ids(notes)), when });
      comments.sent(ids(notes), `later:${key}`);
      return {};
    },
    { pageOnly: true },
  );
  registry.register(
    "later.change",
    (p) => {
      laters.change(...both(p), words(fields(p).text), fields(p).when);
      return {};
    },
    { pageOnly: true },
  );
  registry.register("later.remove", (p) => {
    laters.remove(...both(p));
    comments.back(`later:${both(p)[1]}`);
    return {};
  }, { pageOnly: true });
  registry.register("later.now", async (p) => {
    await laters.sendNow(...both(p));
    return {};
  }, { pageOnly: true });

  /** Null = until the user stops it. */
  const minutes = (v: unknown): number | null => {
    if (v === null) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 7 * 24 * 60) throw new AppError("bad_request", "Pick a time between 1 minute and 7 days.");
    return v;
  };
  registry.register("programs.list", (p) => ({ rows: running.list(id(fields(p).threadId)) }));
  registry.register("programs.start", async (p) => {
    const { commandId, threadId, name, command, folder, minutes: long } = fields(p);
    const line = words(command).trim();
    if (line === "") throw new AppError("bad_request", "Type the command that starts the program.");
    await running.byUser({ id: id(commandId), threadId: id(threadId), name: (words(name).trim() || nameFrom(line)).slice(0, 80), command: line.slice(0, 10_000), folder: words(folder).trim(), minutes: minutes(long) });
    return {};
  }, { pageOnly: true });
  registry.register("programs.stop", async (p) => {
    await running.end(...both(p));
    return {};
  }, { pageOnly: true });
  registry.register("programs.again", async (p) => {
    await running.again(...both(p));
    return {};
  }, { pageOnly: true });
  registry.register("programs.longer", (p) => {
    running.longer(...both(p), minutes(fields(p).minutes));
    return {};
  }, { pageOnly: true });
  registry.register("programs.forget", (p) => {
    running.forget(...both(p));
    return {};
  }, { pageOnly: true });
}
