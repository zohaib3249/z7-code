import type { Elsewhere, Found } from "../workspace/elsewhere.ts";
import { HELPER } from "../skills/builtin.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { type Connection, type Neighbour, type RepoFacts, type RepoMap, type WholeMap, thingOf, throughText } from "./repoMap.ts";

export const CONNECTIONS = `mcp__${USER_SERVER}__connections`;
export const GET_REPO = `mcp__${USER_SERVER}__get_repo`;

/** For every agent of a chat where the team says how its repos hang together. What to do with the answer stands in the answer. */
export const MAP_TEXT = `Before you plan or change something shared (a stream, table, bucket or API, even one field or its meaning), and before you search code for who uses it, ask ${CONNECTIONS} with \`uses\` and its name or a part of it.`;

/** What an agent sees of the connected repos, whoever wrote its own instructions. */
export const connectedText = (repos: readonly Neighbour[]) => `# Connected repos\nThey use the same data as this repo: ${repos.map((n) => n.name).join(", ")}.\n${MAP_TEXT}`;

const SAYS = 'If you changed or planned something shared, end your answer with "Other repos:" and one line for each repo that uses it: its name, what it uses (file and line), and one of "still works", "must change: what" or "not checked: why".';
/** What an agent owes the other repos, on top of what `connections` answers. It also holds for an agent of the user that replaces one of ours. */
export function dutyText({ name, uses }: { name: string; uses: readonly string[] }): string {
  const duty =
    name === "planner"
      ? "If the plan changes something shared, name every repo that uses it, what breaks there, and the order of the changes."
      : name === "tester" || name === "reviewer"
        ? "If the change touches something shared, check that side too: a break there counts like one here."
        : uses.includes("change")
          ? "Before you change something shared, find out who uses it and keep it working for them. Edit another repo only in a folder on this chat's list."
          : "";
  return duty && `# What you owe the other repos\n${duty} The answer of ${CONNECTIONS} says how.`;
}

/** The end of an answer that names several repos: that is when it is needed. */
const OWED = `What this means:
- Keep the change working for the others: for example send the new field beside the old one, and change the reader to take both before you change the writer. If that can't be done, stop before the change, say what breaks where, and let the user decide, unless they already did.
- Never edit the user's folder of another repo. Call add_folder, if you have it, without asking, and work in the folder it gives you.
- ${SAYS}
If you are the main agent:
- Before you plan or change anything, start in one message a helper for this repo (the one made for it, else the planner) and the helper of each repo named above. Ask each where it is written or read (file and line), what breaks there with this change, and what must stay the same. Pass their findings and the user's decisions on to whoever plans and builds.
- For a repo that must change, say in its line that it is being done there now, or give the text for a ticket in a code block (Title, What, Why, Files, How to check). Never write it in Jira yourself.
If nothing shared was changed or planned (a question, or a cause without a fix), leave out this list and the ticket, and say what matters about another repo in the answer itself.`;

/** For every agent that reads. */
export const GET_REPO_LINE = `${GET_REPO}: the code of another repo is needed and not on this computer.`;

export const OFFER_REPO = "mcp__user__offer_repo";
export const OFFER_REPO_LINE = `${OFFER_REPO}: something has to change in a repo. This chat has none, so only the user can connect it, with the button this shows.`;
/** Puts a button in the chat. Connecting is up to the user. */
export function offerRepoTool(find: (repo: string) => Found): OwnTool {
  return {
    name: "offer_repo",
    about: "Offer the user to connect this chat to a repo, so that you can change it here. Say first what has to change. This then shows a button, and only the user can press it: end your answer after the call, and don't say it is connected. Once they press it you go on here with everything you know.",
    takes: { repo: "The name of the repo, or owner/name", why: "What has to change there, in a few plain words" },
    run: async ({ repo }) => {
      const found = find(repo!);
      if (found.othersFork) throw new OwnToolError(`${found.name} is a fork of somebody else, so nothing is changed there.`);
      return `The user sees a button to connect ${found.name}. End your answer now. If they press it, their next message comes with the repo connected.`;
    },
  };
}

/** For every agent of a chat without a repo. */
export const reposText = (root: string) => `# The repos of the team
Each has its pages in ${root}/repos/<repo>/, where index.md says which page holds what; ${root}/index.md lists all repos. You may read all of it, and the code of those repos on this computer. Search in the folder of each repo, not in one above them.
${MAP_TEXT}`;

/** For another program than Claude. */
export const soloReposText = (root: string) => `# The repos of the team
Each has its pages in ${root}/repos/<repo>/, where index.md says which page holds what; ${root}/index.md lists all repos. When the user asks about the team's repos or data, look there first, then in the code of those repos on this computer. When an answer rests on the pages, say from which date they are.`;

/** For the main agent of such a chat. */
export const lookItUpText = (root: string, _start = "", _fetches = false) => `# When the user asks about the team's repos or data
You can look it up, also without a repo in this chat. Go in this order and stop when it is answered: ${CONNECTIONS}, the pages of the repos concerned (start at ${root}/index.md), then the code if the pages don't answer it or may be out of date. For more than a few files start one ${HELPER} per repo, all in one message, each with the repo, its folders and the question.
When an answer rests on the pages, say what date they are from. Helpers that a page names (agents/<name>/…) work only in a chat in their repo.`;

/** The same for an agent that works alone and has no way to other repos but their folders. */
const OWED_ALONE = `What this means:
- Keep the change working for the others: for example send the new field beside the old one, and change the reader to take both before you change the writer. If that can't be done, stop before the change, say what breaks where, and let the user decide, unless they already did.
- Never edit the user's folder of another repo. If its folder can't be opened from here, say which repo still has to be checked.
- ${SAYS}
If nothing shared was changed or planned, leave out this list and say what matters about another repo in the answer itself.`;

const WAY = { in: "reads", out: "writes", both: "reads and writes" } as const;
const MOST = 40;

/** `folderOf` = where the code of a repo is on this computer. */
export function connectionsTool(map: Pick<RepoMap, "whole">, folderOf: (repo: string) => string | null, places?: { elsewhere: Pick<Elsewhere, "find" | "about" | "names" | "stateOf">; threadId: string; /** Told which repos use what was asked for. */ named?: (repos: string[]) => void }, /** For an agent without helpers and without the other tools for repos. */ alone = false): OwnTool {
  const none = alone ? "not on this computer" : "not on this computer; its helper gets it when it starts, or get it with get_repo (ToolSearch finds it)";
  return {
    name: "connections",
    about: `Which repos share something, through what, in which direction and in which files. Give \`uses\` to find every repo that uses a stream, table, bucket or API; give \`repo\` (a name${alone ? ") for its folder" : " or owner/name, also the repo of this chat) for its folders, its branches, what is not committed there and which chat works where,"} and for everything it shares; give nothing for the list of repos.`,
    always: true,
    takes: {},
    mayTake: { uses: "The name of the shared thing or a part of it, for example: partner-rewards or reward_ledger", repo: "The name of a repo" },
    run: async ({ uses = "", repo = "" }) => {
      const whole = map.whole();
      if (places && uses.trim() === "") {
        if (repo.trim() === "") return [whole.repos.length === 0 ? "" : listOf(whole), places.elsewhere.names()].filter(Boolean).join("\n\n") || "There are no repos yet.";
        const found = places.elsewhere.find(repo);
        const shares = whole.repos.find((r) => (found.github && r.github ? r.github.toLowerCase() === `${found.github.owner}/${found.github.name}`.toLowerCase() : r.name.toLowerCase() === found.name.toLowerCase()));
        return [await places.elsewhere.about(found, places.threadId), shares ? ofRepo(whole, shares.name, (name) => folderOf(name) ?? none) : ""].filter(Boolean).join("\n\n");
      }
      if (whole.repos.length === 0) throw new OwnToolError("Nothing is written down about how the repos hang together. Look in the code.");
      const where = (name: string) => folderOf(name) ?? none;
      const users = uses.trim() === "" ? [] : usersNamed(whole, uses.trim());
      places?.named?.(users);
      const states = await Promise.all(users.map(async (name) => {
        const root = folderOf(name);
        const state = root === null || !places ? "" : await places.elsewhere.stateOf(root);
        return state === "" ? [] : [`- ${name}: ${state}`];
      }));
      const said = uses.trim() !== "" ? [usersOf(whole, uses.trim(), where), states.flat().length === 0 ? "" : `Their folders are the user's own:\n${states.flat().join("\n")}`, users.length > 1 ? (alone ? OWED_ALONE : OWED) : ""].filter(Boolean).join("\n\n") : repo.trim() !== "" ? ofRepo(whole, repo.trim(), where) : listOf(whole);
      return whole.broken.length === 0 ? said : `${said}\n\nNot read, so something may be missing: ${whole.broken.map((b) => `${b.path} (${b.why})`).join("; ")}`;
    },
  };
}

/** `bring` = clone it if it is not here; the result is its folder. `some` = only these files. */
export function getRepoTool(find: (repo: string) => Found, bring: (github: string) => Promise<string>, some: (repo: Found, files: string[]) => Promise<{ folder: string; files: string[]; secret: string[]; missing: string[] }>, stateOf: (repo: Found) => Promise<string> = async () => ""): OwnTool {
  return {
    name: "get_repo",
    about: "Get the code of a repo on GitHub onto this computer, so that it can be read with Read and Grep. Returns its folder. With `files` only those are fetched: always do that when a few files or folders are enough. You may read every repo of the user without asking, and the copies of other branches too; only look there, change nothing. Of a repo of somebody else the user is asked first, by the app. The helper of a connected repo gets the code by itself when it starts.",
    takes: { repo: "The name of the repo, or owner/name" },
    mayTake: { files: "Only these files or folders from the top of the repo, one per line, for example: src/orders\nREADME.md or **/*.sql" },
    run: async ({ repo, files = "" }) => {
      const found = find(repo!);
      if (found.root !== null) return [`${found.name} is on this computer already, in ${found.root}. Only read there.`, await stateOf(found)].filter(Boolean).join(" ");
      if (found.github === null) throw new OwnToolError(`It is not known where ${found.name} is on GitHub, and its folder is gone. Tell the user.`);
      const wanted = files.split("\n").map((f) => f.trim()).filter(Boolean);
      if (wanted.length === 0) return `The code of ${found.name} is in ${await bring(`${found.github.owner}/${found.github.name}`)}. Only read there.`;
      const got = await some(found, wanted);
      return [`These files of ${found.name} are in ${got.folder}, as they are on its main branch now:\n${got.files.join("\n")}\nOnly read there; nothing else of the repo is here.`, got.secret.length > 0 ? `Left out, because they may hold passwords or keys: ${got.secret.join(", ")}.` : "", got.missing.length > 0 ? `Not there: ${got.missing.join(", ")}.` : ""].filter(Boolean).join("\n");
    },
  };
}

const dated = (r: RepoFacts) => (r.readOn === null ? "" : `, from ${r.readOn}`);

function named(whole: WholeMap, name: string) {
  const found = whole.repos.find((r) => r.name.toLowerCase() === name.trim().toLowerCase());
  if (!found) throw new OwnToolError(`There is no repo with that name. These are there: ${whole.repos.map((r) => r.name).join(", ")}.`);
  return found;
}

const line = (c: Connection) => `${WAY[c.direction]} ${thingOf(c.id)}${c.config === null ? "" : ` (name in ${c.config})`}${c.what === "" ? "" : `: ${c.what}`}${c.files.length === 0 ? "" : `\n    in ${c.files.join(", ")}`}`;

/** Every repo that has it, and what it does with it. `loose` = nothing has that name, these mention it. */
function search(whole: WholeMap, words: string) {
  // "partner-rewards-dev" is "partner-rewards-{env}".
  const plain = (text: string) => text.toLowerCase().replace(/\{env\}|\{environment\}/g, "").replace(/[-_.](dev|qa|staging|prod|production)\b/g, "").replace(/[-_./: ]+/g, " ").trim();
  const wanted = plain(words);
  if (wanted === "") throw new OwnToolError("Give the name of a stream, table, bucket or API, or a part of it.");
  const by = (test: (c: Connection) => boolean) => whole.repos.map((r) => ({ r, uses: r.connections.filter(test) })).filter(({ uses }) => uses.length > 0);
  const found = by((c) => plain(c.id).includes(wanted) || (c.config !== null && plain(c.config) === wanted));
  return found.length > 0 ? { found, loose: false } : { found: by((c) => plain(`${c.what} ${c.config ?? ""}`).includes(wanted)), loose: true };
}
const usersNamed = (whole: WholeMap, words: string): string[] => {
  const { found, loose } = search(whole, words);
  return loose ? [] : found.map(({ r }) => r.name);
};

function usersOf(whole: WholeMap, words: string, where: (name: string) => string): string {
  const { found, loose } = search(whole, words);
  if (found.length === 0) return `No repo has "${words}" written down. That is not proof that none uses it: search the code. The list of repos comes when you call this with nothing.`;
  const text = found.map(({ r, uses }) => `${r.name} (code: ${where(r.name)}; pages: ${r.folder}${dated(r)})\n${uses.slice(0, MOST).map((c) => `  - ${line(c)}`).join("\n")}`).join("\n");
  return `${loose ? `Nothing has that name; these mention it.\n` : ""}${text}\n\n${found.length === 1 ? "Only this repo has it written down." : `${found.length} repos use it: check each of them.`}`;
}

function ofRepo(whole: WholeMap, name: string, where: (name: string) => string): string {
  const r = named(whole, name);
  const near = r.neighbours.map((n) => `- ${n.name} (code: ${where(n.name)}): ${n.through.map((c) => thingOf(c.id)).join(", ")}`);
  return [`${r.name}: ${r.summary}\nCode: ${where(r.name)}. Pages: ${r.folder}${dated(r)}.`, `What it uses:\n${r.connections.slice(0, MOST * 2).map((c) => `- ${line(c)}`).join("\n") || "- nothing is written down"}`, `Repos that use the same:\n${near.join("\n") || "- none that is written down"}`].join("\n\n");
}

const listOf = (whole: WholeMap) => whole.repos.map((r) => `- ${r.name}: ${r.summary}${r.neighbours.length === 0 ? "" : ` Shares something with ${r.neighbours.map((n) => n.name).join(", ")}.`}`).join("\n");
