import { STOPS, whenText } from "../../../shared/automationText.ts";
import type { FoundChat } from "../../../shared/doing.ts";
import type { MethodName } from "../../../shared/protocol.ts";
import { pullState } from "../../../shared/states.ts";
import type { AutomationFields } from "../../../shared/team.ts";
import type { ReviewFile } from "../../../shared/work.ts";
import { settingsLook } from "./settings.ts";
import { type Look, maybe, num, str, wrong } from "./kinds.ts";

const REPO = { "repo?": "The folder of a repo inside the chat's own" };
const inside = (repo: string | null) => (repo === null ? {} : { repo });
const file = (f: ReviewFile) => `${f.path}${f.from ? ` (was ${f.from})` : ""} [${f.kind}] +${f.additions} -${f.deletions}`;
const look = (name: string, group: string, method: MethodName, about: string, takes: Record<string, string>, run: Look["look"]): Look => ({ kind: "look", name, group, method, about, takes, look: run });
const auto = (a: AutomationFields) => ({ starts: whenText(a.trigger), agent: a.agent ?? "none, it reminds", repo: a.repo ? `${a.repo.owner}/${a.repo.name}` : "every repo", stops: STOPS[a.stop], does: a.what });

export const X = "Extensions of the code page";
const SHOWN_CHATS = 100;
const ONLY = {
  open: (c: FoundChat) => !c.archived,
  finished: (c: FoundChat) => !c.archived && !["running", "queued", "waiting", "limited"].includes(c.state),
  settled: (c: FoundChat) => !c.archived && c.done,
  archived: (c: FoundChat) => c.archived,
};
/** What is brought back is picked: Claude reads names and states, not whole records. */
export const LOOKS: readonly Look[] = [
  look("changes", "Changes and commits", "code.review", "What is changed and not committed: still to review, and accepted", {}, async (_, ctx) => {
    const r = await ctx.read("code.review", { threadId: ctx.threadId });
    return { branch: r.branch, to_review: r.open.map(file), accepted: r.accepted.map(file), ...(r.more > 0 ? { not_listed: r.more } : {}), commits_not_on_github: r.unsent, ...(r.inner.length === 0 ? {} : { repos_inside: r.inner.map((i) => ({ repo: i.path, branch: i.branch, commits_not_on_github: i.unsent })) }) };
  }),
  look("my_pull_request", "Pull requests", "pull.get", "How far this chat's branch is, and its pull request", REPO, async (given, ctx) => {
    const v = await ctx.read("pull.get", { threadId: ctx.threadId, ...inside(maybe(given, "repo")) });
    return { ...(v.not ? { not_possible: v.not } : {}), repo: v.on ? `${v.on.owner}/${v.on.name}` : null, branch: v.branch, goes_into: v.base, here: v.here, pull_request: v.pull && { number: v.pull.number, title: v.pull.title, state: pullState(v.pull).words, checks: v.pull.checkList.map((c) => `${c.name}: ${c.state}`) }, comments: v.comments.length, problem: v.problem };
  }),
  look("pull_requests", "Pull requests", "pull.list", "All open pull requests of this repo, and branches without one; or the merged or closed ones, the last changed first", { "only?": "merged or closed (without being merged)", "words?": "With `only`: of the title, a branch, an author or a number", ...REPO }, async (given, ctx) => {
    const only = maybe(given, "only");
    if (only !== null) {
      if (only !== "merged" && only !== "closed") throw wrong("`only` is one of: merged, closed.");
      const past = await ctx.read("pull.more", { threadId: ctx.threadId, ...inside(maybe(given, "repo")), state: only, find: maybe(given, "words", 200) ?? "", after: null });
      return { [only]: past.open.map((p) => ({ number: p.number, title: p.title, by: p.author, mine: p.mine, branch: p.branch, into: p.base, changed: p.updatedAt.slice(0, 10) })), ...(past.next === null ? {} : { there_are_older_ones: true }) };
    }
    const l = await ctx.read("pull.list", { threadId: ctx.threadId, ...inside(maybe(given, "repo")) });
    return { repo: `${l.repo.owner}/${l.repo.name}`, main: l.main, open: l.open.map((p) => ({ number: p.number, title: p.title, by: p.author, mine: p.mine, branch: p.branch, into: p.base, state: pullState(p).words })), ...(l.more > 0 ? { not_listed: l.more } : {}), branches: l.branches.map((b) => b.name), problem: l.problem };
  }),
  look("pull_request", "Pull requests", "pull.one", "One pull request of this repo: its text, checks and comments", { number: "Its number", ...REPO }, async (given, ctx) => {
    const number = num(given, "number");
    if (number === null) throw wrong("Give `number`.");
    const { pull: p, mine, comments } = await ctx.read("pull.one", { threadId: ctx.threadId, ...inside(maybe(given, "repo")), number });
    return { number, title: p.title, by: p.author, mine, state: pullState(p).words, branch: p.branch, into: p.base, commit: p.headSha, i_may_merge: p.mayMerge, ways_to_merge: p.styles, checks: p.checkList.map((c) => ({ name: c.name, state: c.state, needed: c.required })), text: p.text, comments: comments.map((c) => ({ id: c.id, by: c.author, at: c.path ? `${c.path}:${c.line}` : null, text: c.text })) };
  }),
  look("waiting", "What waits for the user", "decision.list", "What is in the Inbox: questions, plans, drafts", {}, async (_, ctx) => (await ctx.read("decision.list", {})).open.map((d) => ({ what: d.title, kind: d.kind, chat: d.chat, repo: d.repo }))),
  look("news", "What waits for the user", "inbox.feed", "What happened around the user on GitHub and in Jira, newest first: who said what, where they are named", { "only?": "named (somebody names the user), unread, or needs (only the user can go on)" }, async (given, ctx) => {
    const only = maybe(given, "only");
    if (only !== null && !["named", "unread", "needs"].includes(only)) throw wrong("`only` is one of: named, unread, needs.");
    return (await ctx.read("inbox.feed", {})).rows.filter((r) => !r.archived && (only === null || r[only as "named" | "unread" | "needs"])).slice(0, 40).map((r) => ({ title: r.title, place: r.place, by: r.who, said: r.text, at: r.at, names_user: r.named, unread: r.unread, waits_for_user: r.needs, url: r.url }));
  }),
  look("reviews", "What waits for the user", "automations.needs", "Pull requests where somebody waits for the user's review", {}, async (_, ctx) => (await ctx.read("automations.needs", {})).reviews.map((r) => ({ key: r.key, title: r.title, by: r.author, state: r.state, said: r.said, url: r.url }))),
  look("chats", "Chats", "chats.find", "Chats, last used first. settled = the user put it aside as done", { "words?": "Of the title, repo or branch", "only?": "open (not in the archive), finished (open, and nothing goes on or waits in it), settled or archived" }, async (given, ctx) => {
    const { chats: all, more } = await ctx.read("chats.find", { text: maybe(given, "words") ?? "" });
    const only = maybe(given, "only");
    if (only !== null && !Object.hasOwn(ONLY, only)) throw wrong(`\`only\` is one of: ${Object.keys(ONLY).join(", ")}.`);
    const chats = only === null ? all : all.filter(ONLY[only as keyof typeof ONLY]);
    const left = more + Math.max(0, chats.length - SHOWN_CHATS);
    return { this_chat: ctx.threadId, how_many: chats.length, chats: chats.slice(0, SHOWN_CHATS).map((c) => ({ id: c.id, title: c.title, repo: c.repo, branch: c.branch, state: c.state, used: c.updatedAt.slice(0, 10), ...(c.done ? { settled: true } : {}), ...(c.archived ? { archived: true } : {}) })), ...(left > 0 ? { not_listed: left } : {}) };
  }),
  look("repos", "Chats", "repos.list", "The user's repos, here and on GitHub", {}, async (_, ctx) => {
    const { local, remote } = await ctx.read("repos.list", {});
    return { here: local.map((r) => ({ name: ctx.repoName(r.projectId), github: r.github && `${r.github.owner}/${r.github.name}`, ...(r.missing ? { folder_is_gone: true } : {}) })), only_on_github: remote.map((r) => `${r.owner}/${r.name}`) };
  }),
  look("copies", "Chats", "copies.list", "Copies of repos that chats made, their size and what would be lost", {}, async (_, ctx) => (await ctx.read("copies.list", {})).copies.map((c) => ({ path: c.path, repo: c.repo, branch: c.branch, megabytes: c.bytes === null ? null : Math.round(c.bytes / 1e6), last_used: c.lastUsed, in_use: c.busy, only_here: c.stays, chats: c.chats.map((x) => x.title) }))),
  look("automations", "Automations", "automations.list", "The automations, and what they did last", {}, async (_, ctx) => {
    const { automations, runs } = await ctx.read("automations.list", {});
    return { automations: automations.map((a) => ({ id: a.id, title: a.title, on: a.on, made_by_user: a.own, ...auto(a), last: a.last?.said ?? null, next: a.nextAt })), runs: runs.slice(0, 20).map((r) => ({ automation: r.automation, state: r.state, said: r.said, at: r.at })) };
  }),
  look("agents", "Automations", "agents.list", "The agents an automation can work with", {}, async (_, ctx) => (await ctx.read("agents.list", { projectId: null })).agents.filter((a) => a.used).map((a) => ({ name: a.name, about: a.description }))),
  look("tickets", "Tickets", "jira.find", "Find Jira tickets", { words: "Words or a number" }, async (given, ctx) => (await ctx.read("jira.find", { text: str(given, "words", 500) })).tickets.map((t) => ({ key: t.key, title: t.title, status: t.status, for: t.assignee, due: t.due }))),
  look("ticket_steps", "Tickets", "jira.ticket", "Where a ticket stands and where it can go", { ticket: "Its number" }, async (given, ctx) => {
    const { ticket: t, steps, chats } = await ctx.read("jira.ticket", { key: str(given, "ticket", 50).toUpperCase() });
    return { key: t.key, title: t.title, status: t.status, can_go_to: steps.map((s) => s.name), chats };
  }),
  look("plugins", "Plugins, skills and MCP servers", "plugins.list", "Plugins and skills that were added", {}, async (_, ctx) => (await ctx.read("plugins.list", {})).plugins.map((p) => ({ name: p.title, kind: p.kind, on: p.on, from: p.from, skills: p.skills.map((s) => s.name), mcp_servers: p.tools, scripts: p.runs.scripts.map((s) => s.name), commands: p.runs.commands.map((c) => c.name), still_to_fill_in: p.missing }))),
  // Never the values: some are typed in by the user.
  look("mcp_servers", "Plugins, skills and MCP servers", "tools.list", "The MCP servers, on or off, and what is still to be filled in", {}, async (_, ctx) => {
    const { servers, needs } = await ctx.read("tools.list", {});
    return servers.map((s) => ({ name: s.name, about: s.about, on: s.on, still_to_fill_in: needs[s.id] ?? [], last_test: s.tested?.message ?? null }));
  }),
  look("extensions", X, "extensions.list", "The extensions for the code page: colour themes, icon sets, snippets and languages, and which look is used", {}, async (_, ctx) => {
    const { extensions, use } = await ctx.read("extensions.list", {});
    return { extensions: extensions.map((e) => ({ name: e.id, title: e.title, themes: e.themes.map((t) => ({ id: t.id, title: t.title, for: t.dark ? "dark" : "light" })), icons: e.icons, snippets: e.snippets, languages: e.languages })), used: use };
  }),
  look("extension_search", X, "extensions.search", "Search extensions on Open VSX. Only light ones can be added: no language servers, debuggers or other programs", { words: "What to search for", kind: "themes, icons, snippets or languages" }, async (given, ctx) => {
    const kind = str(given, "kind", 20);
    if (kind !== "themes" && kind !== "icons" && kind !== "snippets" && kind !== "languages") throw wrong("`kind` is one of: themes, icons, snippets, languages.");
    return (await ctx.read("extensions.search", { text: str(given, "words", 100), kind })).found.map((e) => ({ name: e.id, title: e.title, about: e.about, downloads: e.downloads, added_already: e.here }));
  }),
  look("artifacts", "Artifacts", "artifacts.list", "The artifacts that were made", { "all?": "true = of all chats, not only this one" }, async (given, ctx) => (await ctx.read("artifacts.list", { threadId: given.all === true ? null : ctx.threadId, deleted: false })).artifacts.slice(0, 100).map((a) => ({ id: a.id, title: a.title, kind: a.kind, version: a.version, chat: a.chat }))),
  settingsLook,
  look("resources", "This computer", "computer.use", "How much processor, memory and disk is in use now, of the whole computer and by Z7 Code with each of its agents", {}, async (_, ctx) => {
    const { cpu, memory, disk, parts } = await ctx.read("computer.use", {});
    const gb = (bytes: number) => Math.round(bytes / 1e8) / 10;
    return {
      processor_percent: { whole_computer: cpu.all, z7_code: cpu.ours },
      memory_gb: { total: gb(memory.total), in_use: gb(memory.used), z7_code: gb(memory.ours) },
      ...(disk ? { disk_gb: { total: gb(disk.total), in_use: gb(disk.used), ...(disk.ours ? { copies_of_repos: gb(disk.ours.copies), chats_and_settings: gb(disk.ours.data), ...(disk.ours.measuring ? { still_measuring: true } : {}) } : {}) } } : {}),
      z7_code_parts: parts.map((p) => ({ what: p.kind, ...(p.chat ? { chat: p.chat.title, chat_id: p.chat.id } : {}), processor_percent: p.cpu, megabytes: Math.round(p.memory / 1e6) })),
    };
  }),
  look("running_programs", "This computer", "mac.running", "Apps and background services that run on this computer, with memory, processor and ports", {}, async (_, ctx) =>
    (await ctx.read("mac.running", {})).programs.slice(0, 80).map((p) => ({ id: p.id, name: p.name, kind: p.kind, megabytes: Math.round(p.memory / 1e6), processor_percent: p.cpu, ...(p.ports.length > 0 ? { ports: p.ports } : {}), ...(p.locked ? { can_not_be_ended: p.locked } : {}) }))),
  look("apps_to_open", "This computer", "mac.apps", "The apps that are on this computer", {}, async (_, ctx) => (await ctx.read("mac.apps", {})).map((a) => a.name)),
  look("limits", "Limits", "limits.get", "How much of Claude's limits is used, when they start anew, and what stops the work", {}, async (_, ctx) => {
    const l = await ctx.read("limits.get", { threadId: ctx.threadId });
    return { limits: l.windows.map((w) => ({ name: w.name, percent_used: w.percent, percent_left: w.percent === null ? null : Math.max(0, 100 - w.percent), starts_anew: w.resetsAt, as_of: w.at })), problem: l.problem, stopped_because: l.stops.map((s) => s.text), agents_at_work: l.working };
  }),
];
