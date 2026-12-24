import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, matchesGlob, sep } from "node:path";
import type { RepoName } from "../../../shared/work.ts";
import type { ChatStore } from "../chats/store.ts";
import type { GitAccess } from "../git/access.ts";
import { gitProblem } from "../git/access.ts";
import type { Branches } from "../git/branches.ts";
import { git } from "../git/git.ts";
import { parseRemote, repoKey } from "../git/remote.ts";
import type { GitHub } from "../github/github.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { realPath } from "../lib/realPath.ts";
import type { SettingsStore } from "../settings/store.ts";
import type { WholeMap } from "../rules/repoMap.ts";
import type { Checkout } from "../skills/otherRepos.ts";
import { remotesOf, remoteUrl } from "../skills/places.ts";
import { isSecretPath } from "../tools/guards.ts";
import { OwnToolError } from "../tools/ownServer.ts";

/** A few files of repos on GitHub, one folder for each chat. */
export const LOOKS = "looks";
const MOST_FILES = 100;
const MOST_NAMES = 12;
const MOST_COPIES = 12;
const SOME_FILES_MS = 3 * 60_000;
const NEWEST_MS = 40_000;
/** What was asked of GitHub so short ago is not asked again. */
const FRESH_MS = 5 * 60_000;
const TOO_SLOW = "GitHub took too long to send it, so it was stopped. What came is kept. Try fewer files, or go on without them and say so.";

/** A repo the user can get at, whether it is on this computer or not. */
export interface Found {
  /** "api-server" */
  name: string;
  /** Null: not on GitHub. */
  github: RepoName | null;
  projectId: string | null;
  /** Its folder on this computer. */
  root: string | null;
  /** Why nothing can be sent there, as the end of "X …". Null = it can, as far as is known. */
  closed: string | null;
  /** One of nobody the user is signed in as. */
  othersFork: boolean;
  /** None of the accounts has it in its list. */
  unlisted: boolean;
}

export interface ElsewhereDeps {
  store: ChatStore;
  github: Pick<GitHub, "repos" | "accounts">;
  access: GitAccess;
  branches: Pick<Branches, "list" | "listAway" | "copies">;
  settings: SettingsStore;
  dataDir: string;
  map: { whole(): WholeMap };
  /** Repos on this computer that are not in the list. */
  beside?: () => Checkout[];
}

const full = (r: RepoName) => `${r.owner}/${r.name}`;
const few = (names: readonly string[], most = MOST_NAMES) => `${names.slice(0, most).join(", ")}${names.length > most ? ` and ${names.length - most} more` : ""}`;

/** Everything one chat can look at outside of its own folder: other branches, other repos, GitHub. */
export class Elsewhere {
  private readonly deps: ElsewhereDeps;
  private readonly looking = new KeyedLock();
  /** When the branches of a folder were last brought up to date for a look. */
  private readonly asked = new Map<string, number>();

  constructor(deps: ElsewhereDeps) {
    this.deps = deps;
  }

  /** What was fetched for a look is of no use after a restart. */
  recover(): void {
    rmSync(join(this.deps.dataDir, LOOKS), { recursive: true, force: true });
  }

  all(): Found[] {
    const { store, github } = this.deps;
    const online = new Map(github.repos({ hidden: true }).map((r) => [repoKey(r), r]));
    const mine = new Set(github.accounts().map((a) => a.login.toLowerCase()));
    const hosts = ["github.com", ...github.accounts().map((a) => a.host)];
    const keys = new Map((store.db.prepare("SELECT id, repo_key FROM projects").all() as { id: string; repo_key: string | null }[]).map((r) => [r.id, r.repo_key]));
    const about = (name: RepoName | null): Pick<Found, "closed" | "othersFork" | "unlisted"> => {
      const r = name && online.get(repoKey(name));
      return { closed: r?.archived ? "is archived on GitHub" : r?.push === false ? "can only be read with your GitHub accounts" : null, othersFork: r?.fork === true && !mine.has(r.owner.toLowerCase()), unlisted: name !== null && !r };
    };
    const here = store.listProjects().map((p): Found => {
      const [host, owner, name] = keys.get(p.id)?.split("/") ?? [];
      // The list on the left writes the name down; before that it stands in the folder itself.
      const github = host && owner && name ? { host, owner, name } : parseRemote(remoteUrl(p.rootPath) ?? "", hosts);
      return { name: github?.name ?? p.title, github, projectId: p.id, root: existsSync(join(p.rootPath, ".git")) ? p.rootPath : null, ...about(github) };
    });
    const known = new Set(here.flatMap((f) => (f.github ? [repoKey(f.github)] : [])));
    const beside = this.deps.beside?.() ?? [];
    return [...here, ...[...online.values()].filter((r) => !known.has(repoKey(r))).map((r): Found => ({ name: r.name, github: { host: r.host, owner: r.owner, name: r.name }, projectId: null, root: at(beside, r), ...about(r) }))];
  }

  /** By its name or "owner/name". Throws what to do when it isn't clear which one is meant. */
  find(wanted: string): Found {
    const words = wanted.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$|\/+$/g, "");
    const low = words.toLowerCase();
    const all = this.all();
    // What the team wrote down is what is meant by a plain name.
    const mapped = this.deps.map.whole().repos.find((r) => r.name.toLowerCase() === low)?.github?.toLowerCase();
    let found = all.filter((f) => f.github && full(f.github).toLowerCase() === (mapped ?? low));
    if (found.length === 0 && !words.includes("/")) found = all.filter((f) => f.name.toLowerCase() === low);
    // Two folders of the same repo are no question: the one that is there.
    const one = new Map(found.toSorted((a, b) => Number(a.root === null) - Number(b.root === null)).reverse().map((f) => [f.github ? repoKey(f.github) : (f.projectId ?? f.name), f]));
    if (one.size > 1) throw new OwnToolError(`More than one repo has this name: ${[...one.values()].map((f) => (f.github ? full(f.github) : `the folder ${f.root}`)).join(", ")}. Give it as owner/name; ask the user if it isn't clear which one is meant.`);
    const [only] = one.values();
    if (only) return only;
    const [owner, name, more] = (mapped ?? words).split("/");
    if (owner && name && more === undefined && /^[\w.-]+$/.test(owner) && /^[\w.-]+$/.test(name)) return { name, github: { host: "github.com", owner, name }, projectId: null, root: at(this.deps.beside?.() ?? [], { owner, name }), closed: "is not in the list of any of your GitHub accounts", othersFork: false, unlisted: true };
    throw new OwnToolError(`No repo called "${words}" is in the user's list, in the working folder or in their GitHub accounts. Call this with nothing for the names, or ask the user for owner/name.`);
  }

  /** The repo and its branches: folders, what is not committed there, and which chat works in them. */
  async about(f: Found, threadId: string): Promise<string> {
    const { store, branches } = this.deps;
    const head = `${f.name}${f.github ? ` (${full(f.github)} on GitHub)` : " (not on GitHub)"}${f.closed ? `: ${f.closed}` : ""}${f.othersFork ? "; a fork of somebody else, so only to read" : ""}`;
    if (f.root !== null && f.projectId === null) return `${head}\n- On this computer, but not in the user's list: ${f.root}. ${await this.stateOf(f.root)}`;
    if (f.root === null || f.projectId === null) {
      if (f.unlisted || !f.github) return `${head}\n- Not on this computer. Get it with get_repo (look it up with ToolSearch) if its code is needed; the user is asked first.`;
      const list = await branches.listAway(f.github, f.projectId);
      return `${head}\n- Not on this computer. For a few files call get_repo (look it up with ToolSearch) with \`files\`, else with only its name.\n- Branches on GitHub: ${few([...(list.main ? [`${list.main} (main)`] : []), ...list.rows.map((r) => r.name)], 30) || (list.problem ?? "none")}`;
    }
    const list = await branches.list(f.projectId);
    const chats = store.listThreads({ projectId: f.projectId });
    const inFolder = (path: string) => {
      const there = chats.filter((t) => t.worktreePath === path);
      return there.length === 0 ? "" : `; ${there.slice(0, 3).map((t) => `${t.id === threadId ? "this chat" : `the chat "${t.title}"`} ${t.runState === "running" || t.runState === "waiting" ? "works here now" : "is here"}`).join(", ")}`;
    };
    const copies = branches.copies(f.projectId).filter((c) => existsSync(join(c.path, ".git")));
    const shown = copies.slice(0, MOST_COPIES);
    const lines = await Promise.all([
      open(f.root).then((o) => `- The user's own folder: ${f.root}, on ${list.own?.branch ?? "no branch"}${o}${inFolder(f.root!)}`),
      this.stateOf(f.root).then((s) => `  ${s}`),
      ...shown.map(async (c) => `- Branch ${c.branch}: ${c.path}${await open(c.path)}${inFolder(c.path)}`),
    ]);
    const made = await Promise.all(foldersBeside(f.root).filter((p) => !copies.some((c) => realPath(c.path) === realPath(p))).slice(0, MOST_COPIES).map(async (p) => {
      const branch = (await git(p, ["branch", "--show-current"])).stdout.trim();
      return { branch, line: `- Branch ${branch || "none"}: ${p}, a folder the user made${await open(p)}` };
    }));
    lines.push(...made.map((m) => m.line));
    const others = list.rows.map((r) => r.name).filter((name) => ![...shown, ...made].some((c) => c.branch === name));
    return [head, ...lines, ...(others.length > 0 ? [`- Other branches, without a folder (read them with \`git show <branch>:<file>\` or \`origin/<branch>\` in the user's folder): ${few(others, 30)}`] : []), `- Main branch: ${list.main ?? "none yet"}`].join("\n");
  }

  /** The names, without asking anybody. */
  names(): string {
    const all = this.all();
    const here = all.filter((f) => f.root !== null);
    const away = all.filter((f) => f.root === null);
    return [here.length > 0 ? `On this computer: ${few(here.map((f) => `${f.name} (${f.root})`), 60)}` : "", away.length > 0 ? `Only on GitHub: ${few(away.map((f) => (f.github ? full(f.github) : f.name)), 60)}` : ""].filter(Boolean).join("\n");
  }

  /**
   * Only these files, not the whole repo. Each chat has its own folder for them, so a yes in one chat is none in
   * another. Files that may hold passwords stay out, and the guardrails of the repo come along.
   */
  someFiles(f: Found, threadId: string, wanted: readonly string[], timeoutMs = SOME_FILES_MS): Promise<{ folder: string; files: string[]; secret: string[]; missing: string[] }> {
    // One that was cut off by a message of the user goes on; the next one waits for it and finds its files.
    return this.looking.run(`${threadId} ${repoKey(f.github!)}`, () => this.fetchSome(f, threadId, wanted, AbortSignal.timeout(timeoutMs)));
  }

  private async fetchSome(f: Found, threadId: string, wanted: readonly string[], signal: AbortSignal): Promise<{ folder: string; files: string[]; secret: string[]; missing: string[] }> {
    const { access, dataDir } = this.deps;
    const repo = f.github!;
    const over = join(dataDir, LOOKS, threadId);
    const folder = join(over, `${repo.owner}-${repo.name}`);
    const env = { GIT_LFS_SKIP_SMUDGE: "1" };
    if (!existsSync(join(folder, ".git"))) {
      mkdirSync(over, { recursive: true });
      rmSync(folder, { recursive: true, force: true });
      const { result } = await access.run(over, repo, (url) => ["clone", "--quiet", "--depth", "1", "--filter=blob:none", "--no-checkout", "--no-tags", "--", url, folder], { signal, timeoutMs: null, env });
      if (result.code !== 0) {
        rmSync(folder, { recursive: true, force: true });
        if (signal.aborted) throw new OwnToolError(TOO_SLOW);
        const kind = gitProblem(result);
        throw new OwnToolError(kind === "denied" ? `None of the user's GitHub accounts can open ${full(repo)}. Tell the user.` : kind === "space" ? "There is no room left on this computer. Tell the user." : `${full(repo)} could not be read from GitHub now. Go on without it and say so.`);
      }
    }
    const tree = await git(folder, ["ls-tree", "-r", "-z", "HEAD"], { signal });
    const ids = new Map(tree.stdout.split("\0").flatMap((l) => {
      const [, id, path] = /^\d+ blob (\w+)\t([^]+)$/.exec(l) ?? [];
      return id && path ? [[path, id] as const] : [];
    }));
    const all = [...ids.keys()];
    const clean = wanted.map((w) => w.trim().replace(/^\.?\/+/, "").replace(/\/+$/, "")).filter(Boolean);
    const fits = (path: string, w: string) => path === w || path.startsWith(`${w}/`) || matchesGlob(path, w);
    const missing = clean.filter((w) => !all.some((p) => fits(p, w)));
    const hit = all.filter((p) => clean.some((w) => fits(p, w)));
    const secret = hit.filter((p) => isSecretPath(p));
    const files = hit.filter((p) => !isSecretPath(p));
    if (files.length > MOST_FILES) throw new OwnToolError(`These are ${files.length} files, and at most ${MOST_FILES} can be fetched this way. Name fewer, or get the whole repo: call get_repo without \`files\`.`);
    if (files.length === 0) {
      const near = [...new Set(all.map((p) => (p.includes("/") ? `${p.split("/")[0]}/` : p)))];
      throw new OwnToolError(secret.length > 0 ? `${few(secret)} may hold passwords or keys, and Z7 Code never opens those.` : `${full(repo)} has no ${clean.join(", ")}. At its top are: ${few(near, 40)}`);
    }
    const guards = all.filter((p) => p === ".code/guardrails.json");
    const needed = [...new Set([...files, ...guards])].filter((p) => !existsSync(join(folder, p)));
    if (needed.length === 0) return { folder, files, secret, missing };
    const at = { signal, timeoutMs: null, env };
    // All at once: `restore` by itself asks GitHub for one file after the other, about a second each. A server that
    // doesn't give them out this way still gives them to `restore`.
    await access.asAccount(folder, repo, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin", "origin"], { ...at, input: `${[...new Set(needed.map((p) => ids.get(p)!))].join("\n")}\n` });
    if (signal.aborted) throw new OwnToolError(TOO_SLOW);
    const got = await access.asAccount(folder, repo, ["--literal-pathspecs", "restore", "--source=HEAD", "--worktree", "--", ...needed], at);
    if (signal.aborted) throw new OwnToolError(TOO_SLOW);
    if (got.code !== 0) throw new OwnToolError(gitProblem(got) === "space" ? "There is no room left on this computer. Tell the user." : "The files could not be read from GitHub now. Try again, or go on without them and say so.");
    return { folder, files, secret, missing };
  }

  /**
   * Which branch a folder is on and how old that is. A folder of the user can be from last year, so it also says how to
   * read the main branch without touching it. `newest` = ask GitHub for that first; only `origin/…` changes.
   */
  async stateOf(root: string, newest: RepoName | null = null): Promise<string> {
    const fresh = newest !== null && (await this.askNewest(root, newest));
    const says = async (...args: string[]) => {
      const r = await git(root, args, { timeoutMs: 20_000 });
      return r.code === 0 ? r.stdout.trim() : "";
    };
    const [branch, day, head] = await Promise.all([says("branch", "--show-current"), says("log", "-1", "--format=%cs"), says("symbolic-ref", "--short", "refs/remotes/origin/HEAD")]);
    if (day === "") return "";
    let main = "";
    for (const name of [head, "origin/main", "origin/master"]) if (main === "" && name !== "" && (await says("rev-parse", "--verify", "--quiet", `${name}^{commit}`)) !== "") main = name;
    const on = `It is on ${branch === "" ? "no branch" : `the branch ${branch}`}, last commit ${day}`;
    if (main === "") return `${on}.`;
    const [behind, ahead, mainDay] = await Promise.all([says("rev-list", "--count", `HEAD..${main}`), says("rev-list", "--count", `${main}..HEAD`), says("log", "-1", "--format=%cs", main)]);
    const known = `${main} (last commit ${mainDay}${fresh ? ", asked GitHub just now" : ", as it was when it was last fetched"})`;
    if (behind === "0" && ahead === "0") return `${on}, the same as ${known}.`;
    return `${on}: ${behind} commits behind ${known}${ahead === "0" ? "" : `, ${ahead} of its own`}. So its files are not how the repo is now. Read that with \`git -C ${root} show ${main}:<file>\` and \`git -C ${root} grep <text> ${main}\`, and say which one an answer rests on.`;
  }

  private askNewest(root: string, repo: RepoName): Promise<boolean> {
    return this.looking.run(root, async () => {
      if (Date.now() - (this.asked.get(root) ?? 0) < FRESH_MS) return true;
      if (remotesOf(root).get("origin") !== full(repo).toLowerCase()) return false;
      const { result } = await this.deps.access.run(root, repo, (url) => ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--end-of-options", url, "+refs/heads/*:refs/remotes/origin/*"], { timeoutMs: NEWEST_MS });
      if (result.code === 0) this.asked.set(root, Date.now());
      return result.code === 0;
    });
  }

  /** Folders outside of the list with a repo of the user or of the team in them. */
  private besides(): string[] {
    const found = this.deps.beside?.() ?? [];
    if (found.length === 0) return [];
    const team = this.deps.map.whole().repos;
    const known = new Set([...this.deps.github.repos({ hidden: true }).map(full), ...team.flatMap((r) => r.github ?? [])].map((n) => n.toLowerCase()));
    // Some have no address written down.
    const names = team.filter((r) => r.github === null).map((r) => r.name.toLowerCase());
    return found.filter((c) => c.repos.some((r) => known.has(r) || names.includes(r.split("/")[1]!))).map((c) => c.path);
  }

  /** Where a chat may read without a card: all repos in the list, the copies of them, and what it got itself. */
  readable(threadId: string, path: string): boolean {
    const at = realPath(path);
    const holds = (folders: string[]) => folders.some((f) => inside(at, realPath(f)));
    return holds([...this.deps.store.listProjects().flatMap((p) => [p.rootPath, ...foldersBeside(p.rootPath)]), this.deps.settings.get().copiesFolder, join(this.deps.dataDir, LOOKS, threadId)]) || holds(this.besides());
  }

  /** The main folders of the repos a file belongs to: their guardrails count, wherever the chat is. */
  rootsOf(path: string): string[] {
    const { store, dataDir, settings } = this.deps;
    const looks = join(dataDir, LOOKS);
    if (inside(path, looks)) {
      const [thread, repo] = path.slice(looks.length + 1).split(sep);
      return thread && repo ? [join(looks, thread, repo)] : [];
    }
    if (inside(path, settings.get().copiesFolder)) {
      // The repo's own folder too: taking a guardrail out in a branch doesn't switch it off.
      const rows = store.db.prepare("SELECT c.path, p.root_path AS root FROM copies c JOIN projects p ON p.id = c.project_id").all() as { path: string; root: string }[];
      return rows.filter((r) => inside(path, r.path)).flatMap((r) => [r.path, r.root]);
    }
    const listed = store.listProjects().map((p) => p.rootPath).flatMap((r) => (inside(path, r) ? [r] : foldersBeside(r).filter((f) => inside(path, realPath(f))).flatMap((f) => [f, r])));
    return listed.length > 0 ? listed : this.besides().filter((f) => inside(realPath(path), realPath(f)));
  }
}

const at = (beside: readonly Checkout[], repo: Pick<RepoName, "owner" | "name">) => {
  const all = beside.filter((c) => c.repos.includes(`${repo.owner}/${repo.name}`.toLowerCase()));
  return (all.find((c) => basename(c.path).toLowerCase() === repo.name.toLowerCase()) ?? all[0])?.path ?? null;
};
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

/** Worktrees of this repo. Only those that point back to it, so a line written into `.git` opens no other folder. */
function foldersBeside(root: string): string[] {
  const kept = join(root, ".git", "worktrees");
  const read = (file: string) => {
    try {
      return readFileSync(file, "utf8").trim();
    } catch {
      return "";
    }
  };
  let names: string[] = [];
  try {
    names = readdirSync(kept);
  } catch {
    // It has none, or is one itself.
  }
  return names.flatMap((name) => {
    const at = read(join(kept, name, "gitdir"));
    if (!at.endsWith(`${sep}.git`)) return [];
    const back = read(at).replace(/^gitdir: /, "");
    return back !== "" && realPath(back) === realPath(join(kept, name)) ? [dirname(at)] : [];
  });
}

/** What is not committed there, as the words behind the folder. */
async function open(folder: string): Promise<string> {
  const r = await git(folder, ["status", "--porcelain", "-z", "--no-renames"], { timeoutMs: 20_000 });
  if (r.code !== 0) return "";
  const names = r.stdout.split("\0").filter(Boolean).map((l) => l.slice(3));
  return names.length === 0 ? "" : `; not committed: ${few(names)}`;
}
