import { STOPS, whenText } from "../../../shared/automationText.ts";
import { AGENT_OF, isMode, MODE_NAMES } from "../../../shared/modes.ts";
import { notHere } from "../../../shared/notHere.ts";
import type { FoundChat } from "../../../shared/doing.ts";
import type { AutomationFields, Runs, ToolServerFields } from "../../../shared/team.ts";
import type { ChatFrom, ChatMode, RepoName } from "../../../shared/work.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { checkReady, readFields } from "../automations/fields.ts";
import { quoted } from "../jira/tools.ts";
import { AppError } from "../lib/errors.ts";
import { checkFields } from "../tools/servers/servers.ts";
import { X } from "./looks.ts";
import { changeSetting } from "./settings.ts";
import { type Ctx, type Do, exact, fact, type Given, listed, many, maybe, num, type Ready, Stopped, str, theOne, words, wrong, yes } from "./kinds.ts";

const MOST_CHATS = 200;
const orWrongAsync = <T>(work: Promise<T>): Promise<T> => work.catch((err: unknown) => Promise.reject(err instanceof AppError ? wrong(err.message) : err));
const chatHref = (id: string) => `/chat/${encodeURIComponent(id)}`;
/** What the app says no to while the card is made goes to Claude. */
const orWrong = <T>(work: () => T): T => {
  try {
    return work();
  } catch (err) {
    throw err instanceof AppError ? wrong(err.message) : err;
  }
};

// ---------- chats ----------

const CHAT = "Its id or exact title, from `chats`";
async function chatOf(given: Given, ctx: Ctx, name = "chat"): Promise<FoundChat> {
  const said = maybe(given, name) ?? ctx.threadId;
  const { chats } = await ctx.read("chats.find", { text: said });
  return theOne(chats, said, "chat", (c) => [c.id, c.title]);
}
const chatFacts = (c: FoundChat) => [fact("Chat", c.title), ...(c.repo ? [fact("Repo", [c.repo, c.branch].filter(Boolean).join(", "))] : [])];

/** A repo by its name or "owner/name": here, or on GitHub. */
async function repoOf(said: string, ctx: Ctx): Promise<{ projectId: string; name: string; here: boolean; github: RepoName | null }> {
  const { local, remote } = await ctx.read("repos.list", {});
  const here = local.filter((r) => !r.missing).map((r) => ({ projectId: r.projectId, name: ctx.repoName(r.projectId), here: !r.coming, github: r.github }));
  const away = remote.map((r) => ({ projectId: notHere(r), name: r.name, here: false, github: { host: r.host, owner: r.owner, name: r.name } }));
  return theOne([...here, ...away.filter((a) => !here.some((h) => h.github && notHere(h.github) === a.projectId))], said, "repo", (r) => [r.name, r.github && `${r.github.owner}/${r.github.name}`]);
}

const startChat: Do = {
  kind: "ask",
  name: "start_chat",
  group: "Chats",
  methods: ["chat.start"],
  about: "Start a new chat, in this repo or another one",
  takes: {
    text: "The first message, complete: the new chat knows nothing of this one",
    "repo?": "The name of the repo, or none for a chat without one. Left out = this one",
    "mode?": "auto, brainstorm, plan, investigate or debug. Left out = auto",
    "branch?": "Go on with this branch. Left out = a new branch",
    "ticket?": "The Jira ticket it is about, like APP-133",
  },
  prepare: async (given, ctx) => {
    const text = str(given, "text");
    const mode = maybe(given, "mode") ?? "auto";
    if (!isMode(mode)) throw wrong(`\`mode\` is one of: ${Object.keys(MODE_NAMES).join(", ")}.`);
    const said = maybe(given, "repo");
    const own = (await ctx.read("repos.list", {})).local.find((r) => r.projectId === ctx.projectId);
    const repo = said === "none" || (said === null && !own) ? null : said === null ? { projectId: own!.projectId, name: ctx.repoName(own!.projectId), here: true } : await repoOf(said, ctx);
    const branch = maybe(given, "branch", 250);
    const ticket = maybe(given, "ticket", 50);
    return {
      words: `Start a chat ${repo ? `in ${repo.name}` : "without a repo"}`,
      yes: "Start the chat",
      facts: [fact("First message", text), ...(repo ? [fact("Way of working", MODE_NAMES[mode]), fact("Branch", branch ?? "A new one, in a copy of its own")] : []), ...(ticket ? [fact("Ticket", ticket)] : [])],
      careful: [...(repo && !repo.here ? ["The repo is not on this computer yet, so it is fetched from GitHub first."] : []), "The agent there starts right away and uses some of your limit."],
      with: { projectId: repo?.projectId ?? WITHOUT_REPO, mode, from: branch === null ? { new: null } : { branch }, text, ticket },
    };
  },
  run: async (step, ctx) => {
    const { projectId, mode, from, text, ticket } = step.with as { projectId: string; mode: ChatMode; from: ChatFrom; text: string; ticket: string | null };
    const { threadId } = await ctx.call("chat.start", { commandId: ctx.commandId, projectId, mode, agent: projectId === WITHOUT_REPO ? null : AGENT_OF[mode], from, text, attachments: [], ...(ticket === null ? {} : { ticket }) });
    return { said: "The chat has started.", href: chatHref(threadId), out: { chat: threadId } };
  },
};

const sendToChat: Do = {
  kind: "ask",
  name: "write_to_chat",
  group: "Chats",
  methods: ["thread.send"],
  about: "Send a message to another chat",
  takes: { chat: CHAT, text: "The message, as the user would write it" },
  prepare: async (given, ctx) => {
    const text = str(given, "text");
    const chat = await chatOf({ chat: str(given, "chat") }, ctx);
    if (chat.id === ctx.threadId) throw wrong("That is this chat.");
    if (chat.archived) throw wrong("That chat is archived. Bring it back first with `archive_chats` and archived false.");
    // Its message box would take this as the answer to what is asked there.
    if (chat.state === "waiting") throw wrong("That chat waits for an answer of the user. Only they give it, in that chat or the Inbox.");
    return { words: `Write to the chat “${chat.title}”`, yes: "Send", facts: [fact("Message", text), ...chatFacts(chat)], careful: ["The agent there answers it, which uses some of your limit."], with: { chat: chat.id, text } };
  },
  run: async (step, ctx) => {
    const { chat, text } = step.with as { chat: string; text: string };
    const now = (await ctx.read("chats.find", { text: chat })).chats[0];
    if (now?.state === "waiting") throw new Stopped("That chat waits for an answer of yours now. Give it there first.");
    await ctx.call("thread.send", { commandId: ctx.commandId, threadId: chat, text });
    return { said: "Sent.", href: chatHref(chat) };
  },
};

const simpleChat = (kind: "now" | "ask", name: string, method: "thread.rename" | "thread.settle" | "thread.stop" | "thread.delete", about: string, takes: Record<string, string>, make: (given: Given, chat: FoundChat, ctx: Ctx) => Promise<Omit<Ready, "facts" | "with"> & { more?: Ready["with"]; done: string }>): Do => ({
  kind,
  name,
  group: "Chats",
  methods: [method],
  about,
  takes: { "chat?": `${CHAT}. Left out = this chat`, ...takes },
  prepare: async (given, ctx) => {
    const chat = await chatOf(given, ctx);
    const { more = {}, done, ...ready } = await make(given, chat, ctx);
    return { ...ready, facts: chatFacts(chat), with: { params: { threadId: chat.id, ...more }, done, href: method === "thread.delete" || chat.id === ctx.threadId ? null : chatHref(chat.id) } };
  },
  run: async (step, ctx) => {
    const { params, done, href } = step.with as { params: never; done: string; href: string | null };
    await ctx.call(method, params);
    return { said: done, ...(href === null ? {} : { href }) };
  },
});

const WORKS: readonly string[] = ["running", "queued", "waiting", "limited"];
const archiveChats: Do = {
  kind: "ask",
  name: "archive_chats",
  group: "Chats",
  methods: ["thread.archive"],
  about: "Put chats in the archive, one or many, or bring them back",
  takes: { chats: "Their ids, from `chats`: all of them in one step", "archived?": "false = bring them back" },
  prepare: async (given, ctx) => {
    const archived = yes(given, "archived", true);
    const said = words(given, "chats");
    if (said.length === 0) throw wrong("Give `chats`.");
    if (said.length > MOST_CHATS) throw wrong(`At most ${MOST_CHATS} chats at once.`);
    const all = (await ctx.read("chats.find", { text: "" })).chats;
    const picked: FoundChat[] = [];
    // An old one is not among the last ones used, but is still found by its id.
    for (const one of said) {
      const chat = all.find((c) => c.id === one) ?? (await chatOf({ chat: one }, ctx));
      if (!picked.some((p) => p.id === chat.id)) picked.push(chat);
    }
    if (archived && picked.some((c) => c.id === ctx.threadId)) throw wrong("This chat can't archive itself, the card would go with it. Leave it out and say so: the user does it in the menu of the chat in the left bar.");
    const already = picked.find((c) => c.archived === archived);
    if (already) throw wrong(`“${already.title}” is ${archived ? "in the archive already" : "not in the archive"}. Leave it out.`);
    const busy = picked.filter((c) => WORKS.includes(c.state));
    const one = picked.length === 1 ? `the chat “${picked[0]!.title}”` : many(picked.length, "chat");
    return {
      words: archived ? `Archive ${one}` : `Bring ${one} back`,
      yes: archived ? "Archive" : "Bring back",
      facts: picked.length === 1 ? chatFacts(picked[0]!) : [listed("Chats", picked.map((c) => [c.title, c.repo].filter(Boolean).join(", ")))],
      careful: archived ? [...(busy.length > 0 ? [`Not finished yet, and stopped by this: ${busy.map((c) => c.title).join(", ")}.`] : []), "Their terminals and previews are closed."] : [],
      with: { ids: picked.map((c) => c.id), archived },
    };
  },
  run: async (step, ctx) => {
    const { ids, archived } = step.with as { ids: string[]; archived: boolean };
    for (const [i, id] of ids.entries()) {
      try {
        await ctx.call("thread.archive", { threadId: id, archived });
      } catch (err) {
        if (!(err instanceof AppError || err instanceof Stopped)) throw err;
        throw new Stopped(`${err.message}${ids.length === 1 ? "" : ` ${i} of ${ids.length} chats were done before that, the others not.`}`);
      }
    }
    return { said: archived ? `Archived ${many(ids.length, "chat")}.` : `${many(ids.length, "chat")} back in the left bar.` };
  },
};

const chats: readonly Do[] = [
  startChat,
  sendToChat,
  simpleChat("now", "rename_chat", "thread.rename", "Give a chat another name", { title: "The new name" }, async (given, chat) => {
    const title = str(given, "title", 200);
    return { words: `Name this chat “${title}”`, yes: "Rename", more: { title }, done: `The chat “${chat.title}” is now called “${title}”.` };
  }),
  simpleChat("now", "settle_chat", "thread.settle", "Put a chat under Settled in the left bar, or back up", { "settled?": "false = back up" }, async (given, chat) => {
    const settled = yes(given, "settled", true);
    return { words: settled ? `Settle the chat “${chat.title}”` : `Bring “${chat.title}” back up`, yes: settled ? "Settle" : "Bring back up", more: { settled }, done: settled ? `“${chat.title}” stands under Settled now. A new message brings it back up.` : `“${chat.title}” is back up in the left bar.` };
  }),
  simpleChat("ask", "stop_chat", "thread.stop", "Stop the answer another chat is working on", {}, async (_, chat, ctx) => {
    if (chat.id === ctx.threadId) throw wrong("That is this chat: just end your answer.");
    if (!["running", "queued", "waiting"].includes(chat.state)) throw wrong("Nothing is being worked on in that chat.");
    return { words: `Stop the chat “${chat.title}”`, yes: "Stop it", careful: ["What it did so far stays."], done: "Stopped." };
  }),
  archiveChats,
  simpleChat("ask", "delete_chat", "thread.delete", "Delete a chat for good", {}, async (_, chat, ctx) => {
    if (chat.id === ctx.threadId) throw wrong("This chat can't delete itself. The user does it in the menu of the chat in the left bar.");
    const left = await ctx.read("thread.leftover", { threadId: chat.id });
    const kept = left && left.files + left.commits > 0 ? `${[left.files > 0 && many(left.files, "changed file"), left.commits > 0 && many(left.commits, "commit")].filter(Boolean).join(" and ")} on ${left.branch} ${left.files + left.commits === 1 ? "is" : "are"} only on this computer. The folder stays at ${left.path}.` : null;
    return { words: `Delete the chat “${chat.title}”`, yes: "Delete the chat", careful: ["Everything written in it is gone. This can't be taken back.", ...(kept ? [kept] : [])], done: "Deleted." };
  }),
];

const removeCopies: Do = {
  kind: "ask",
  name: "remove_copies",
  group: "Chats",
  methods: ["copies.remove"],
  about: "Remove copies of repos that chats made, to free disk space",
  takes: { copies: "The paths, as `copies` names them" },
  prepare: async (given, ctx) => {
    const all = (await ctx.read("copies.list", {})).copies;
    const picked = words(given, "copies").map((p) => theOne(all, p, "copy", (c) => [c.path]));
    if (picked.length === 0) throw wrong("Give `copies`.");
    const busy = picked.find((c) => c.busy);
    if (busy) throw wrong(`An agent works in ${busy.path}, so it can't be removed now.`);
    const lose = picked.filter((c) => c.stays.length > 0);
    return {
      words: `Remove ${many(picked.length, "copy", "copies")}`,
      yes: "Remove",
      facts: [listed("Folders", picked.map((c) => [c.path, c.branch].filter(Boolean).join("  ")))],
      careful: lose.length === 0 ? [] : [`Work that is only on this computer would be lost in: ${lose.map((c) => c.path).join(", ")}`],
      with: { copies: picked.map((c) => ({ path: c.path, seen: c.seen })) },
    };
  },
  run: async (step, ctx) => {
    const { removed, stayed } = await ctx.call("copies.remove", { copies: step.with.copies as { path: string; seen: string }[] });
    if (stayed.length > 0) throw new Stopped(`${removed > 0 ? `${many(removed, "copy", "copies")} removed. ` : ""}These stayed: ${stayed.map((s) => `${s.path} (${s.why})`).join(", ")}`);
    return { said: `Removed ${many(removed, "copy", "copies")}.` };
  },
};

const removeRepo: Do = {
  kind: "ask",
  name: "remove_repo",
  group: "Chats",
  methods: ["project.remove"],
  about: "Remove a repo from the list; its folder stays",
  takes: { repo: "Its name, from `repos`" },
  prepare: async (given, ctx) => {
    const repo = await repoOf(str(given, "repo"), ctx);
    const row = (await ctx.read("repos.list", {})).local.find((r) => r.projectId === repo.projectId);
    if (!row) throw wrong("That repo is not on this computer, so there is nothing to remove.");
    if (repo.projectId === ctx.projectId) throw wrong("This chat is in that repo. The user removes it in the menu of the repo in the left bar.");
    return { words: `Remove ${repo.name} from the list`, yes: "Remove from the list", facts: row.github ? [fact("On GitHub", `${row.github.owner}/${row.github.name}`)] : [], careful: ["Its folder and its chats are kept. Open the folder again to get them back."], with: { projectId: repo.projectId } };
  },
  run: async (step, ctx) => {
    await ctx.call("project.remove", { projectId: step.with.projectId as string });
    return { said: "Removed from the list. The folder is still there." };
  },
};

const endProgram: Do = {
  kind: "ask",
  name: "end_program",
  group: "This computer",
  methods: ["mac.end"],
  about: "Quit an app or a background service on this computer",
  takes: { program: "Its name or id, from `running_programs`", "force?": "true = end it at once, when quitting did not work" },
  prepare: async (given, ctx) => {
    const p = theOne((await ctx.read("mac.running", {})).programs, str(given, "program"), "program", (r) => [r.name, r.id]);
    if (p.locked !== null) throw wrong(p.locked);
    const force = yes(given, "force");
    return {
      words: `${force ? "Force quit" : p.service ? "Stop" : "Quit"} ${p.name}`,
      yes: force ? "Force quit" : p.service ? "Stop" : "Quit",
      facts: p.ports.length > 0 ? [fact("Listens on", `port ${p.ports.join(", ")}`)] : [],
      careful: [...(force ? ["What is not saved in it is lost."] : []), ...(p.kind === "background" ? ["What uses it stops working."] : [])],
      with: { id: p.id, force },
    };
  },
  run: async (step, ctx) => {
    const { said, gone } = await ctx.call("mac.end", { id: step.with.id as string, force: step.with.force === true });
    if (!gone) throw new Stopped(said);
    return { said };
  },
};

const openApp: Do = {
  kind: "ask",
  name: "open_app",
  group: "This computer",
  methods: ["mac.open"],
  about: "Open an app on this computer",
  takes: { app: "Its name, from `apps_to_open`" },
  prepare: async (given, ctx) => {
    const app = theOne(await ctx.read("mac.apps", {}), str(given, "app"), "app", (a) => [a.name, a.path]);
    return { words: `Open ${app.name}`, yes: "Open", facts: [], with: { path: app.path } };
  },
  run: async (step, ctx) => ({ said: (await ctx.call("mac.open", { path: step.with.path as string })).said }),
};

const deleteArtifact: Do = {
  kind: "ask",
  name: "delete_artifact",
  group: "Artifacts",
  methods: ["artifacts.remove"],
  about: "Delete an artifact",
  takes: { artifact: "Its id or title, from `artifacts`" },
  prepare: async (given, ctx) => {
    const a = theOne((await ctx.read("artifacts.list", { threadId: null, deleted: false })).artifacts, str(given, "artifact"), "artifact", (x) => [x.id, x.title]);
    return { words: `Delete the artifact “${a.title}”`, yes: "Delete", facts: [fact("Version", String(a.version)), ...(a.chat ? [fact("Made in the chat", a.chat)] : [])], careful: ["On the page Artifacts it can be brought back."], with: { id: a.id } };
  },
  run: async (step, ctx) => {
    await ctx.call("artifacts.remove", { id: step.with.id as string });
    return { said: "Deleted.", href: "/artifacts" };
  },
};

// ---------- automations ----------

const A = "Automations";
const automation = async (given: Given, ctx: Ctx) => {
  const { automations, mention } = await ctx.read("automations.list", {});
  return theOne([...automations, mention], str(given, "automation"), "automation", (a) => [a.id, a.title]);
};
const autoFacts = (f: AutomationFields) => [
  fact("Starts when", whenText(f.trigger)),
  fact(f.agent === null ? "Reminds you" : "What the agent does", f.what),
  ...(f.agent === null ? [] : [fact("Agent", f.agent), fact("Stops for you", STOPS[f.stop]), fact("Opens a pull request", f.opensPull ? "Yes, when it changed something" : "No")]),
  fact("Repo", f.repo === null ? "Every repo" : `${f.repo.owner}/${f.repo.name}`),
];

const FIELDS = {
  "title?": 'Short, beginning with when: "Every Monday", "When a check fails"',
  "what?": "What the agent has to do, complete. For a reminder: what the user is told",
  "starts?": "ticket (one is assigned to the user), label, check (fails on their pull request), comment, merged, conflict, commits (somebody else pushed), approved, closed, waiting, review (asked of the user), mention, or time",
  "label?": "For label",
  "waiting_days?": "For waiting: 1 to 60",
  "days?": "For time: a list of numbers, 0 = Sunday",
  "at?": 'For time, like "09:00"',
  "agent?": "The name of the agent, or none = it only reminds",
  "repo?": 'Name or "owner/name", or none = every repo. For time with an agent it is needed',
  "stops?": "needed (goes on by itself), change (only plans, the user starts it) or push (asks before anything leaves the computer)",
  "opens_pull?": "true = opens a pull request when it changed something",
};
/** What Claude gave, over what is there. Checked as if it came from the page. */
async function automationFields(given: Given, ctx: Ctx, was: AutomationFields | null): Promise<AutomationFields> {
  const agents = (await ctx.read("agents.list", { projectId: null })).agents.filter((a) => a.used).map((a) => a.name);
  const asked = maybe(given, "agent");
  const agent = asked === null ? (was?.agent ?? null) : asked === "none" ? null : asked;
  if (asked !== null && agent !== null && !agents.includes(agent)) throw wrong(`There is no agent "${agent}". There are: ${agents.join(", ")}`);
  const said = maybe(given, "repo");
  const repo = said === null ? (was?.repo ?? null) : said === "none" ? null : (await repoOf(said, ctx)).github;
  if (said !== null && said !== "none" && repo === null) throw wrong("This repo is not on GitHub, so an automation can't work in it.");
  const old = was?.trigger;
  const starts = maybe(given, "starts") ?? old?.kind;
  const trigger =
    starts === "label" ? { kind: starts, label: given.label ?? (old?.kind === "label" ? old.label : undefined) }
    : starts === "waiting" ? { kind: starts, days: num(given, "waiting_days") ?? (old?.kind === "waiting" ? old.days : null) }
    : starts === "time" ? { kind: starts, days: given.days ?? (old?.kind === "time" ? old.days : undefined), at: given.at ?? (old?.kind === "time" ? old.at : "09:00") }
    : { kind: starts };
  return orWrong(() => {
    const f = readFields({ title: given.title ?? was?.title, what: given.what ?? was?.what, agent, repo, stop: given.stops ?? was?.stop ?? "push", trigger, opensPull: yes(given, "opens_pull", was?.opensPull ?? false) }, [...agents, ...(was?.agent ? [was.agent] : [])]);
    checkReady(f);
    return f;
  });
}
const BY_ITSELF = (f: AutomationFields) => `It works without you from then on${f.stop === "needed" ? " and sends what it did without asking" : ""}, and uses some of your limit each time.`;

const makeAutomation: Do = {
  kind: "ask",
  name: "make_automation",
  group: A,
  methods: ["automations.save", "automations.turn"],
  about: "Make an automation: something an agent does by itself, or a reminder",
  takes: { title: FIELDS["title?"], what: FIELDS["what?"], starts: FIELDS["starts?"], ...Object.fromEntries(Object.entries(FIELDS).filter(([k]) => !["title?", "what?", "starts?"].includes(k))), "on?": "false = leave it off at first" },
  prepare: async (given, ctx) => {
    const fields = await automationFields(given, ctx, null);
    const on = yes(given, "on", true);
    return {
      words: `Make the automation “${fields.title}”${on ? " and turn it on" : ""}`,
      yes: on ? "Make it and turn it on" : "Make it",
      facts: autoFacts(fields),
      careful: on && fields.agent !== null ? [BY_ITSELF(fields)] : [],
      with: { fields, on },
    };
  },
  run: async (step, ctx) => {
    const { fields, on } = step.with as { fields: AutomationFields; on: boolean };
    const { saved } = await ctx.call("automations.save", { id: null, commandId: ctx.commandId, fields });
    if (on) await ctx.call("automations.turn", { id: saved, on: true });
    return { said: on ? "It is made and on." : "It is made and still off.", href: "/settings/automations", out: { automation: saved } };
  },
};

const changeAutomation: Do = {
  kind: "ask",
  name: "change_automation",
  group: A,
  methods: ["automations.save"],
  about: "Change an automation. What is left out stays as it is",
  takes: { automation: "Its id or title, from `automations`", ...FIELDS },
  prepare: async (given, ctx) => {
    const a = await automation(given, ctx);
    const was: AutomationFields = { title: a.title, what: a.what, agent: a.agent, repo: a.repo, stop: a.stop, trigger: a.trigger, opensPull: a.opensPull };
    if (!a.own && ["title", "starts", "label", "waiting_days", "days", "at", "agent", "opens_pull"].some((k) => given[k] !== undefined)) throw wrong("This one belongs to the app: only `what`, `repo` and `stops` can be changed.");
    const fields = await automationFields(given, ctx, was);
    const [old, next] = [new Map(autoFacts(was).map((f) => [f.label, f.text])), autoFacts(fields)];
    const other = next.filter((f) => old.get(f.label) !== f.text);
    const gone = autoFacts(was).filter((f) => !next.some((n) => n.label === f.label));
    if (other.length + gone.length === 0 && fields.title === was.title) throw wrong("Nothing would be different.");
    return {
      words: `Change the automation “${a.title}”`,
      yes: "Change it",
      facts: [...(fields.title === was.title ? [] : [fact("New name", fields.title)]), ...next, ...[...other, ...gone].flatMap((f) => (old.has(f.label) ? [fact(`Until now: ${f.label.toLowerCase()}`, old.get(f.label)!)] : []))],
      careful: a.on && fields.agent !== null ? [`It is on. ${BY_ITSELF(fields)}`] : [],
      with: { id: a.id, fields },
    };
  },
  run: async (step, ctx) => {
    const { id, fields } = step.with as { id: string; fields: AutomationFields };
    await ctx.call("automations.save", { id, commandId: ctx.commandId, fields });
    return { said: "Changed.", href: "/settings/automations" };
  },
};

const automations: readonly Do[] = [
  makeAutomation,
  changeAutomation,
  {
    kind: "ask",
    name: "turn_automation",
    group: A,
    methods: ["automations.turn"],
    about: "Turn an automation on or off",
    takes: { automation: "Its id or title, from `automations`", on: "true or false" },
    prepare: async (given, ctx) => {
      const a = await automation(given, ctx);
      const on = yes(given, "on", true);
      if (a.on === on) throw wrong(`It is ${on ? "on" : "off"} already.`);
      return { words: `Turn the automation “${a.title}” ${on ? "on" : "off"}`, yes: on ? "Turn on" : "Turn off", facts: autoFacts(a), careful: on && a.agent !== null ? ["It works without you from then on and uses some of your limit each time."] : [], with: { id: a.id, on } };
    },
    run: async (step, ctx) => {
      const { id, on } = step.with as { id: string; on: boolean };
      await ctx.call("automations.turn", { id, on });
      return { said: on ? "It is on." : "It is off.", href: "/settings/automations" };
    },
  },
  {
    kind: "ask",
    name: "run_automation",
    group: A,
    methods: ["automations.run"],
    about: "Run an automation once, now",
    takes: { automation: "Its id or title, from `automations`" },
    prepare: async (given, ctx) => {
      const a = await automation(given, ctx);
      return { words: `Run the automation “${a.title}” now`, yes: "Run now", facts: autoFacts(a), careful: a.agent === null ? [] : ["It uses some of your limit."], with: { id: a.id } };
    },
    run: async (step, ctx) => {
      const { said, started } = await ctx.call("automations.run", { id: step.with.id as string, commandId: ctx.commandId });
      if (!started) throw new Stopped(said);
      return { said, href: "/settings/automations" };
    },
  },
  {
    kind: "ask",
    name: "delete_automation",
    group: A,
    methods: ["automations.remove"],
    about: "Delete an automation of the user",
    takes: { automation: "Its id or title, from `automations`" },
    prepare: async (given, ctx) => {
      const a = await automation(given, ctx);
      if (!a.own) throw wrong("This one belongs to the app and can only be turned off.");
      return { words: `Delete the automation “${a.title}”`, yes: "Delete", facts: autoFacts(a), careful: ["This can't be taken back."], with: { id: a.id } };
    },
    run: async (step, ctx) => {
      await ctx.call("automations.remove", { id: step.with.id as string });
      return { said: "Deleted." };
    },
  },
];

// ---------- tickets ----------

const T = "Tickets";
const TICKET = { "ticket?": "Its number, like APP-133. Left out = the one of this chat" };
async function ticketOf(given: Given, ctx: Ctx) {
  const key = maybe(given, "ticket", 50) ?? (await ctx.read("ticket.of", { threadId: ctx.threadId })).ticket?.key;
  if (!key) throw wrong("This chat has no ticket. Give its number as `ticket`.");
  return ctx.read("jira.ticket", { key: key.toUpperCase() });
}
const tickets: readonly Do[] = [
  {
    kind: "ask",
    name: "move_ticket",
    group: T,
    methods: ["jira.move"],
    about: "Move a Jira ticket to another step",
    takes: { ...TICKET, to: 'The step, like "In Review"' },
    prepare: async (given, ctx) => {
      const { ticket, steps } = await ticketOf(given, ctx);
      const step = theOne(steps, str(given, "to"), `step for ${ticket.key} now`, (s) => [s.name]);
      return { words: `Move ${ticket.key} to ${step.name}`, yes: "Move it", facts: [fact("Ticket", ticket.title), fact("Now", ticket.status)], with: { key: ticket.key, step: step.id, status: ticket.status, name: step.name } };
    },
    check: async (step, ctx) => {
      const { ticket } = await ctx.read("jira.ticket", { key: step.with.key as string });
      if (ticket.status !== step.with.status) throw new Stopped(`Somebody moved it to ${ticket.status} meanwhile.`);
    },
    run: async (step, ctx) => {
      await ctx.call("jira.move", { key: step.with.key as string, step: step.with.step as string });
      return { said: `${step.with.key as string} is in ${step.with.name as string}.` };
    },
  },
  {
    kind: "ask",
    name: "comment_ticket",
    group: T,
    methods: ["jira.comment"],
    about: "Write a comment under a Jira ticket",
    takes: { ...TICKET, text: "The comment" },
    prepare: async (given, ctx) => {
      const text = str(given, "text", 30_000);
      const { ticket } = await ticketOf(given, ctx);
      return { words: `Comment on ${ticket.key}`, yes: "Send", facts: [fact("Your words in Jira", text), fact("Ticket", ticket.title)], with: { key: ticket.key, text } };
    },
    run: async (step, ctx) => {
      await ctx.call("jira.comment", { key: step.with.key as string, text: step.with.text as string });
      return { said: "Sent." };
    },
  },
  {
    kind: "ask",
    name: "attach_to_ticket",
    group: T,
    methods: ["jira.attach"],
    about: "Put a file on a Jira ticket",
    takes: { ...TICKET, file: "A file in a folder of this chat, by its path. At most 5 MB" },
    prepare: async (given, ctx) => {
      const path = str(given, "file", 4_000);
      const { ticket } = await ticketOf(given, ctx);
      const { name, size, hash } = await ctx.read("jira.attachable", { threadId: ctx.threadId, path });
      return { words: `Put ${name} on ${ticket.key}`, yes: "Send", facts: [fact("File", `${path}, ${size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`}`), fact("Ticket", ticket.title)], with: { key: ticket.key, path, hash, name } };
    },
    run: async (step, ctx) => {
      await ctx.call("jira.attach", { key: step.with.key as string, threadId: ctx.threadId, path: step.with.path as string, hash: step.with.hash as string });
      return { said: `${step.with.name as string} is on ${step.with.key as string}.` };
    },
  },
  {
    kind: "now",
    name: "link_ticket",
    group: T,
    methods: ["ticket.link"],
    about: "Say which ticket this chat is about, or that it is about none",
    takes: { ticket: "Its number, or none" },
    prepare: async (given, ctx) => {
      const said = str(given, "ticket", 50);
      if (said === "none") return { words: "This chat is about no ticket", yes: "Do it", facts: [], with: { key: null } };
      const { ticket } = await ticketOf(given, ctx);
      return { words: `This chat is about ${ticket.key}`, yes: "Do it", facts: [fact("Ticket", ticket.title)], with: { key: ticket.key, title: ticket.title } };
    },
    run: async (step, ctx) => {
      const { key, title } = step.with as { key: string | null; title?: string };
      await ctx.call("ticket.link", { threadId: ctx.threadId, key });
      return key === null ? { said: "This chat is no longer about a ticket." } : { said: `This chat is now about ${key}: ${title}`, href: `/inbox/${encodeURIComponent(`ticket:${key}`)}` };
    },
  },
];

// ---------- plugins, skills, MCP servers ----------

const P = "Plugins, skills and MCP servers";
const MCP_PAGE = "/settings/mcp";

const addMcp: Do = {
  kind: "ask",
  name: "add_mcp_server",
  group: P,
  methods: ["plugins.add"],
  about: "Add an MCP server",
  takes: { settings: "From its instructions: the JSON part with the outer brackets, the whole command, or its web address. Leave passwords and keys as empty text: the user fills them in themselves" },
  prepare: async (given, ctx) => {
    const text = str(given, "settings", 50_000);
    const { tools } = await ctx.read("tools.read", { text });
    for (const t of tools) {
      // Claude must not handle what stands there: the user types it in Settings.
      const held = t.values.find((v) => v.secret && v.value !== null);
      if (held) throw wrong(`Leave the value of ${held.name} empty. The user fills it in themselves in Settings under MCP servers.`);
      orWrong(() => checkFields({ ...t, values: t.values.filter((v) => v.value !== null) }));
    }
    const look = await ctx.read("plugins.look", { text });
    if (look.items.some((i) => i.kind !== "tool")) throw wrong("This is a plugin or skill. Use `add_plugin`.");
    const names = tools.map((t) => t.name);
    if (look.items.length !== tools.length) throw wrong("Not all of it could be read. Give one server at a time.");
    const taken = (await ctx.read("tools.list", {})).servers.find((s) => names.includes(s.name));
    if (taken) throw wrong(`There is already one called ${taken.name}.`);
    const open = tools.flatMap((t) => t.values.filter((v) => v.value === null).map((v) => v.name));
    return {
      words: `Add the MCP server${tools.length === 1 ? "" : "s"} ${names.join(", ")}`,
      yes: "Add it",
      facts: tools.flatMap((t: ToolServerFields) => [
        ...(tools.length > 1 ? [fact("Name", t.name)] : []),
        t.kind === "program" ? exact("Starts this program on this computer", [t.command, ...t.args].map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(" ")) : exact("Sends to this address", t.url),
        ...(t.values.length === 0 ? [] : [listed("Values", t.values.map((v) => `${v.name}: ${v.value ?? "you fill this in"}`))]),
      ]),
      careful: [...(open.length > 0 ? [`It stays off until you fill in ${open.join(", ")} in Settings under MCP servers.`] : []), "Agents in every repo can use its tools. Only add it if you trust who made it."],
      with: { look: look.id, keys: look.items.map((i) => i.key), names },
    };
  },
  check: async (step, ctx) => {
    const names = step.with.names as string[];
    const taken = (await ctx.read("tools.list", {})).servers.find((x) => names.includes(x.name));
    if (taken) throw new Stopped(`There is one called ${taken.name} by now.`);
  },
  run: add(MCP_PAGE),
};
function add(page: string): Do["run"] {
  return async (step, ctx) => {
    const { look, keys } = step.with as { look: string; keys: string[] };
    const { added, notes, fill } = await ctx.call("plugins.add", { look, keys });
    if (added.length === 0) throw new Stopped(notes.join(" ") || "Nothing was added.");
    return { said: [`Added: ${added.join(", ")}.`, ...notes, fill.length > 0 ? "A value is still missing. Fill it in under MCP servers, then it is on." : ""].filter(Boolean).join(" "), href: fill.length > 0 ? MCP_PAGE : page };
  };
}
const startsPrograms = (r: Runs) => r.scripts.length + r.commands.length + r.hooks.length > 0;
/** What it may do on this computer, for the card. */
const runs = (r: Runs): Ready["facts"] => {
  const named = (all: Runs["scripts"]) => all.map((s) => `${s.name}: ${s.about} ${s.changes ? "May change files of the chat." : "Only reads."}`);
  return [
    ...(r.agents.length > 0 ? [listed("Agents", r.agents)] : []),
    ...(r.scripts.length > 0 ? [listed("Programs agents may run", named(r.scripts))] : []),
    ...(r.commands.length > 0 ? [listed("Programs you can run", named(r.commands))] : []),
    ...(r.hooks.length > 0 ? [listed("Starts programs by itself", r.hooks)] : []),
    ...(r.settings.length > 0 ? [listed("Asks you for", r.settings)] : []),
  ];
};
const addPlugin: Do = {
  kind: "ask",
  name: "add_plugin",
  group: P,
  methods: ["plugins.add"],
  about: "Add a plugin or skill from GitHub or a folder",
  takes: { from: "The repo like owner/name, its web address, or a folder on this computer", "names?": "Which ones, when there are several. Left out and several there = you get the list" },
  prepare: async (given, ctx) => {
    const look = await ctx.read("plugins.look", { text: str(given, "from", 2_000) });
    if (look.items.some((i) => i.kind === "tool")) throw wrong("This is an MCP server. Use `add_mcp_server`.");
    const names = words(given, "names");
    if (names.length === 0 && look.items.length > 1) throw wrong(`There are ${look.items.length} things in it. Ask the user which, then give \`names\`:\n${quoted(look.items.slice(0, 80).map((i) => `- ${i.title}${i.here ? " (added already)" : ""}: ${i.about.slice(0, 200)}`).join("\n"))}`);
    const bad = (names.length === 0 ? look.items : look.items.filter((i) => names.includes(i.title))).find((i) => i.broken !== null);
    if (bad) throw wrong(`${bad.title} can't be added. ${bad.broken}`);
    const items = names.length === 0 ? look.items : names.map((n) => theOne(look.items, n, "plugin or skill", (i) => [i.key, i.title]));
    return {
      words: `Add ${items.map((i) => `the ${i.kind} ${i.title}`).join(", ")}`,
      yes: "Add",
      facts: [
        exact("From", look.from),
        ...items.flatMap((i) => [
          ...(items.length > 1 ? [fact("Name", i.title)] : []),
          ...(i.about ? [fact("It says about itself", i.about)] : []),
          i.skills === null ? fact("Skills", "Known once it is added") : listed(many(i.skills.length, "Skill"), i.skills),
          ...(i.tools.length > 0 ? [listed("MCP servers, which run programs", i.tools)] : []),
          ...runs(i.runs),
          ...(i.left.length > 0 ? [fact("Not used here", i.left.join(", "))] : []),
          ...(i.here ? [fact("Replaces", "The one you added before")] : []),
        ]),
      ],
      careful: [...(items.some((i) => i.tools.length > 0 || startsPrograms(i.runs)) ? ["It runs programs on this computer, so it stays off until you switch it on in Settings under Plugins."] : []), "Agents in every repo follow what stands in it. Only add it if you trust who made it."],
      with: { look: look.id, keys: items.map((i) => i.key) },
    };
  },
  // What was looked at is kept and is what gets added, whatever stands there by now.
  check: async () => {},
  run: add("/settings/plugins"),
};

const turnOf = (name: string, about: string, list: string, find: (given: Given, ctx: Ctx) => Promise<{ id: string; title: string; on: boolean; facts: Ready["facts"] }>, method: "plugins.turn" | "tools.turn", page: string): Do => ({
  kind: "ask",
  name,
  group: P,
  methods: [method],
  about,
  takes: { name: `As \`${list}\` names it`, on: "true or false" },
  prepare: async (given, ctx) => {
    const it = await find(given, ctx);
    const on = yes(given, "on", true);
    if (it.on === on) throw wrong(`It is ${on ? "on" : "off"} already.`);
    return { words: `Turn ${it.title} ${on ? "on" : "off"}`, yes: on ? "Turn on" : "Turn off", facts: it.facts, with: { id: it.id, on } };
  },
  run: async (step, ctx) => {
    const { id, on } = step.with as { id: string; on: boolean };
    await ctx.call(method, { id, on });
    return { said: on ? "It is on, from the next message of each chat." : "It is off, from the next message of each chat.", href: page };
  },
});
const removeOf = (name: string, about: string, list: string, find: Parameters<typeof turnOf>[3], method: "plugins.remove" | "tools.remove"): Do => ({
  kind: "ask",
  name,
  group: P,
  methods: [method],
  about,
  takes: { name: `As \`${list}\` names it` },
  prepare: async (given, ctx) => {
    const it = await find(given, ctx);
    return { words: `Remove ${it.title}`, yes: "Remove", facts: it.facts, careful: ["What you filled in for it is removed too."], with: { id: it.id } };
  },
  run: async (step, ctx) => {
    await ctx.call(method, { id: step.with.id as string });
    return { said: "Removed." };
  },
});
const plugin: Parameters<typeof turnOf>[3] = async (given, ctx) => {
  const p = theOne((await ctx.read("plugins.list", {})).plugins, str(given, "name"), "plugin or skill", (x) => [x.id, x.title]);
  return { id: p.id, title: `the ${p.kind} ${p.title}`, on: p.on, facts: [exact("From", p.from), listed(many(p.skills.length, "Skill"), p.skills.map((s) => s.name)), ...(p.tools.length > 0 ? [listed("MCP servers", p.tools)] : []), ...runs(p.runs)] };
};
const server: Parameters<typeof turnOf>[3] = async (given, ctx) => {
  const s = theOne((await ctx.read("tools.list", {})).servers, str(given, "name"), "MCP server", (x) => [x.id, x.name]);
  return { id: s.id, title: `the MCP server ${s.name}`, on: s.on, facts: [s.kind === "program" ? exact("Program", [s.command, ...s.args].join(" ")) : exact("Address", s.url)] };
};

// ---------- extensions of the code page ----------

const EXTENSIONS_PAGE = "/settings/extensions";
const extensions: readonly Do[] = [
  {
    kind: "ask",
    name: "add_extension",
    group: X,
    methods: ["extensions.add"],
    about: "Add a colour theme, icon set, snippets or a language to the code page. Its look counts at once",
    takes: { name: "As `extension_search` names it, like publisher.name" },
    prepare: async (given, ctx) => {
      const e = await orWrongAsync(ctx.read("extensions.look", { id: str(given, "name", 200) }));
      if (e.here) throw wrong("It is added already. `use_look` picks what counts.");
      return { words: `Add the extension ${e.title}`, yes: "Add", facts: [exact("From Open VSX", e.id), ...(e.about ? [fact("It says about itself", e.about)] : []), fact("Used by", many(e.downloads, "download"))], careful: ["Only its colours, icons, snippets and languages are taken. No program of it is run."], with: { id: e.id } };
    },
    check: async (step, ctx) => {
      if ((await ctx.read("extensions.look", { id: step.with.id as string })).here) throw new Stopped("It was added meanwhile.");
    },
    run: async (step, ctx) => {
      await ctx.call("extensions.add", { id: step.with.id as string });
      return { said: "It is added and counts on the page Code.", href: EXTENSIONS_PAGE };
    },
  },
  {
    kind: "ask",
    name: "remove_extension",
    group: X,
    methods: ["extensions.remove"],
    about: "Remove an extension of the code page",
    takes: { name: "As `extensions` names it" },
    prepare: async (given, ctx) => {
      const e = theOne((await ctx.read("extensions.list", {})).extensions, str(given, "name", 200), "extension", (x) => [x.id, x.title]);
      return { words: `Remove the extension ${e.title}`, yes: "Remove", facts: [exact("Name", e.id)], with: { id: e.id } };
    },
    run: async (step, ctx) => {
      await ctx.call("extensions.remove", { id: step.with.id as string });
      return { said: "Removed.", href: EXTENSIONS_PAGE };
    },
  },
  {
    kind: "ask",
    name: "use_look",
    group: X,
    methods: ["extensions.use"],
    about: "Pick which added colour theme or icon set the code page uses",
    takes: { for: "dark, light or icons", look: "The id from `extensions`, or usual for the app's own" },
    prepare: async (given, ctx) => {
      const [of, said] = [str(given, "for", 20), str(given, "look", 200)];
      if (of !== "dark" && of !== "light" && of !== "icons") throw wrong("`for` is one of: dark, light, icons.");
      const all = (await ctx.read("extensions.list", {})).extensions.flatMap((e): { id: string; title: string }[] => (of === "icons" ? e.icons : e.themes.filter((t) => t.dark === (of === "dark"))));
      const one = said === "usual" ? null : theOne(all, said, "look", (x) => [x.id, x.title]);
      const place = { dark: "colours when it is dark", light: "colours when it is light", icons: "icons" }[of];
      return { words: `Use ${one ? one.title : "the app's own"} for the ${place}`, yes: "Use it", facts: [], with: { of, id: one?.id ?? null } };
    },
    run: async (step, ctx) => {
      await ctx.call("extensions.use", { [step.with.of as string]: step.with.id as string | null });
      return { said: "It counts now on the page Code.", href: EXTENSIONS_PAGE };
    },
  },
];

export const REST: readonly Do[] = [
  ...chats,
  removeCopies,
  removeRepo,
  deleteArtifact,
  ...automations,
  ...tickets,
  endProgram,
  openApp,
  ...extensions,
  addPlugin,
  turnOf("turn_plugin", "Turn a plugin or skill on or off", "plugins", plugin, "plugins.turn", "/settings/plugins"),
  removeOf("remove_plugin", "Remove a plugin or skill", "plugins", plugin, "plugins.remove"),
  addMcp,
  turnOf("turn_mcp_server", "Turn an MCP server on or off", "mcp_servers", server, "tools.turn", MCP_PAGE),
  removeOf("remove_mcp_server", "Remove an MCP server", "mcp_servers", server, "tools.remove"),
  changeSetting,
];
