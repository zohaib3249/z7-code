import type { MergeStyle } from "../github/pullTypes.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { ChatPull } from "./chatPull.ts";
import { looksLikeSha } from "./parts.ts";
import type { PullPart, PullTask } from "./types.ts";

const STYLES: readonly MergeStyle[] = ["squash", "merge", "rebase"];
const TASKS: readonly PullTask[] = ["checks", "main", "commit", "accepted", "others"];

export function registerPullMethods(registry: MethodRegistry, pull: ChatPull): void {
  const id = (v: unknown) => textOf(v, 200);
  const free = (v: unknown, max: number) => {
    if (typeof v !== "string" || v.length > max) throw reload();
    return v;
  };
  /** A repo inside the chat's own. */
  const repo = (p: unknown) => (fields(p).repo ? id(fields(p).repo) : "");
  /** Not the chat's own one: another of the repo. */
  const numberOf = (p: unknown) => {
    const { number } = fields(p);
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) throw reload();
    return number;
  };
  const other = (p: unknown) => (fields(p).number === undefined ? null : numberOf(p));
  const sha = (v: unknown) => {
    if (typeof v !== "string" || !looksLikeSha(v)) throw reload();
    return v;
  };
  const partOf = (v: unknown): PullPart => {
    if (v === null || v === undefined) return null;
    const { commit, from, to } = fields(v);
    return commit !== undefined ? { commit: sha(commit) } : { from: from === null ? null : sha(from), to: sha(to) };
  };
  /** Git reads what begins with a dash as an option. */
  const branch = (v: unknown) => {
    const name = textOf(v, 250);
    if (name.startsWith("-") || /[\s~^:?*[\\]|\.\.|@\{/.test(name)) throw reload();
    return name;
  };
  const within = (p: unknown) => [id(fields(p).threadId), repo(p), numberOf(p), sha(fields(p).headSha)] as const;
  const nothing = async (work: Promise<unknown>) => {
    await work;
    return {};
  };
  registry.register("pull.get", (p) => pull.get(id(fields(p).threadId), repo(p), true));
  registry.register("pull.again", (p) => nothing(pull.again(id(fields(p).threadId), repo(p), other(p))));
  registry.register("pull.open", (p) => {
    const { threadId, title, text, draft, commandId } = fields(p);
    return pull.open(id(threadId), { title: free(title, 1_000), text: free(text, 60_000), draft: draft === true, commandId: id(commandId), repo: repo(p), sure: fields(p).sure === true });
  });
  registry.register("pull.push", (p) => pull.push(id(fields(p).threadId), repo(p), fields(p).sure === true));
  registry.register("pull.ready", (p) => nothing(pull.ready(id(fields(p).threadId), repo(p), other(p))));
  registry.register("pull.rerun", (p) => nothing(pull.rerun(id(fields(p).threadId), id(fields(p).commandId), repo(p), other(p))));
  registry.register("pull.reply", (p) => {
    const { threadId, to, text, commandId } = fields(p);
    return nothing(pull.reply(id(threadId), { to: to === null ? null : id(to), text: free(text, 60_000), commandId: id(commandId) }, repo(p), other(p)));
  });
  registry.register("pull.merge", (p) => {
    const { threadId, style, headSha, commandId } = fields(p);
    if (!STYLES.includes(style as MergeStyle)) throw reload();
    return nothing(pull.merge(id(threadId), { style: style as MergeStyle, headSha: id(headSha), commandId: id(commandId) }, repo(p), other(p)));
  });
  registry.register("pull.answer", (p) => nothing(pull.answer(id(fields(p).threadId), id(fields(p).comment), id(fields(p).commandId), repo(p))));
  registry.register("pull.leave", (p) => nothing(pull.leave(id(fields(p).threadId), id(fields(p).comment), repo(p))));
  registry.register("pull.change", (p) => nothing(pull.change(id(fields(p).threadId), id(fields(p).comment), id(fields(p).commandId), repo(p))));
  registry.register("pull.fix", (p) => {
    const { threadId, task, commandId } = fields(p);
    if (!TASKS.includes(task as PullTask)) throw reload();
    return nothing(pull.fix(id(threadId), task as PullTask, id(commandId), repo(p)));
  });
  registry.register("pull.take", (p) => pull.take(id(fields(p).threadId), id(fields(p).commandId), repo(p)));
  registry.register("pull.putAway", (p) => pull.putAway(id(fields(p).threadId)));

  registry.register("pull.list", (p) => pull.others.list(id(fields(p).threadId), repo(p), true));
  registry.register("pull.more", (p) => {
    const { threadId, state = "open", find, after } = fields(p);
    if (state !== "open" && state !== "merged" && state !== "closed") throw reload();
    return pull.others.more(id(threadId), repo(p), { state, find: free(find, 200).trim(), after: after === null ? null : textOf(after, 4_000) }, true);
  });
  registry.register("pull.branches", (p) => {
    const { threadId, find, most } = fields(p);
    if (typeof most !== "number" || !Number.isInteger(most) || most < 1) throw reload();
    return pull.others.branches(id(threadId), repo(p), free(find, 200), most);
  });
  registry.register("pull.one", (p) => pull.one(id(fields(p).threadId), repo(p), numberOf(p), true));
  registry.register("pull.from", (p) => pull.others.from(id(fields(p).threadId), repo(p), branch(fields(p).branch), fields(p).base ? branch(fields(p).base) : null));
  registry.register("pull.openFrom", (p) => {
    const { threadId, base, head, title, text, draft, commandId, sure } = fields(p);
    return pull.openFrom(id(threadId), repo(p), { branch: branch(fields(p).branch), base: branch(base), head: sha(head), title: free(title, 1_000), text: free(text, 60_000), draft: draft === true, commandId: id(commandId), sure: sure === true });
  });
  registry.register("pull.write", (p) => pull.others.write(id(fields(p).threadId), repo(p), { branch: branch(fields(p).branch), base: branch(fields(p).base), commandId: id(fields(p).commandId) }));
  registry.register("pull.written", (p) => pull.others.written(id(fields(p).threadId), repo(p), branch(fields(p).branch)));
  registry.register("pull.commits", (p) => pull.others.commits(...within(p), fields(p).before === undefined ? null : textOf(fields(p).before, 1_000)));
  registry.register("pull.revisions", (p) => pull.others.revisions(...within(p)));
  registry.register("pull.changes", (p) => pull.others.changes(...within(p), partOf(fields(p).part)));
  registry.register("pull.file", (p) => pull.others.file(...within(p), partOf(fields(p).part), textOf(fields(p).path, 4_000), fields(p).whole === true));
  registry.register("pull.attach", (p) => pull.others.attach(...within(p), partOf(fields(p).part)));
  // An agent in a chat can run commands; what the user decides must come from the page.
  registry.onlyPage("pull.open", "pull.push", "pull.ready", "pull.rerun", "pull.reply", "pull.merge", "pull.putAway", "pull.openFrom", "pull.write", "pull.attach");
}
