import { knownWindows } from "../chats/context.ts";
import { AppError } from "../lib/errors.ts";
import { OwnToolError } from "../tools/ownServer.ts";
import { realPath } from "../lib/realPath.ts";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Attachments, longTextsOf } from "../chats/attachments.ts";
import { Contexts } from "../context/contexts.ts";
import { LineComments } from "../chats/comments.ts";
import type { ChatStore } from "../chats/store.ts";
import { GitAccess } from "../git/access.ts";
import { Branches } from "../git/branches.ts";
import { Commits } from "../git/commits.ts";
import { Reviews } from "../git/review.ts";
import { innerOf } from "../git/inner.ts";
import { nameBranch } from "../git/nameBranch.ts";
import { Snapshots } from "../git/snapshots.ts";
import { Clones } from "../git/clones.ts";
import { GitHub } from "../github/github.ts";
import { Pulls } from "../github/pulls.ts";
import type { Accounts } from "../accounts/accounts.ts";
import { claudeAs } from "../accounts/homes.ts";
import type { ApiConnections } from "../providers/api/connections.ts";
import { claudeSignIn, claudeStatus, claudeVersion } from "../providers/claude/status.ts";
import { AgentPrograms, type AgentProgramsDeps } from "../providers/programs.ts";
import { Asks } from "../runs/asks.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { Team } from "../team.ts";
import { Agreements } from "./agreed.ts";
import { ChatNotes } from "./chatNotes.ts";
import { Chats } from "./chats.ts";
import { Editing } from "./editing.ts";
import { Elsewhere } from "./elsewhere.ts";
import { Folders } from "./folders.ts";
import { Copies } from "./copies.ts";
import { ChatFiles } from "./files.ts";
import { SetupFrom } from "./setupFrom.ts";
import { Packages, readyText } from "./packages.ts";
import { PlanBook } from "./plans.ts";
import { Repos } from "./repos.ts";
import { Sessions } from "./sessions.ts";
import { Setup } from "./setup.ts";
import { Previews } from "../preview/previews.ts";
import { Programs } from "../programs/programs.ts";
import { Pythons } from "./pythons.ts";
import type { Play } from "../../../shared/work.ts";
import { playByHand, playsOf } from "./plays.ts";
import { type ByHand, Terminals } from "./terminals.ts";
import { Languages } from "../language/languages.ts";
import { TextSearches } from "./textSearch.ts";
import { SeldomIgnored } from "./ignored.ts";
import { FolderWatch } from "./watch.ts";
import { chatsAt } from "./chatsAt.ts";

export interface WorkDeps {
  db: DatabaseSync;
  store: ChatStore;
  team: Team;
  /** Files added to messages are kept in here. */
  dataDir: string;
  ghPath: string;
  claudePath?: string | undefined;
  /** Agent programs besides Claude. Left out = none, so a test never starts a real one. */
  others?: AgentProgramsDeps["others"];
  /** The sign-ins of the programs. Left out = each one has only its own. */
  accounts?: Accounts;
  /** The user's own services for models. */
  apiModels?: ApiConnections;
  trashPath?: string | undefined;
  /** Where GitHub is found; tests use a folder. */
  gitBase?: (host: string) => string;
  env?: NodeJS.ProcessEnv;
}

/** Repos, GitHub and what is done in the repos. Nothing runs before `start`. */
export interface Work {
  github: GitHub;
  repos: Repos;
  access: GitAccess;
  pulls: Pulls;
  clones: Clones;
  setup: Setup;
  /** Another folder a repo is set up in. */
  setupFrom: SetupFrom;
  branches: Branches;
  /** What the copies of repos take up, and putting them away. */
  copies: Copies;
  /** What is installed in the user's folders, for the copies. */
  packages: Packages;
  attachments: Attachments;
  /** What was said in Slack or a meeting, for messages. */
  contexts: Contexts;
  asks: Asks;
  /** Other repos and branches, for a chat to look at. */
  elsewhere: Elsewhere;
  snapshots: Snapshots;
  comments: LineComments;
  files: ChatFiles;
  editing: Editing;
  textSearch: TextSearches;
  commits: Commits;
  /** What the user accepts of the changes, and rejects. */
  reviews: Reviews;
  terminals: Terminals;
  watch: FolderWatch;
  /** Errors, imports and code rules, for the editor and for agents. */
  languages: Languages;
  /** Claude and the other agent programs a chat can work with. */
  agentPrograms: AgentPrograms;
  accounts: Accounts | null;
  apiModels: ApiConnections | null;
  /** Starting chats works once `connect` was called. */
  chats: Chats;
  /** What a chat works in besides its own folder. */
  folders: Folders;
  /** What was said to Claude in the terminal, and going on with it. */
  sessions: Sessions;
  agreed: Agreements;
  /** What a chat settled, for its agents to look up. */
  chatNotes: ChatNotes;
  previews: Previews;
  /** What the app starts and ends again: pages, their steps, programs of a chat. */
  programs: Programs;
  /** The folder of a chat is taken away: whoever has something running there ends it. */
  onLeave: (path: string) => Promise<void>;
  /** What can be run from an open file, and one of those for a terminal. */
  plays(threadId: string, path: string): Play[];
  play(threadId: string, path: string, id: string): ByHand;
  /** Which Python runs in a folder. */
  pythons: Pythons;
  plans: PlanBook;
  /** Clones a repo of the team into the working folder if it is not here. "owner/name" in, its folder out. `step` = how far it is. */
  getRepo(github: string, step?: (words: string) => void): Promise<string>;
  connect(runs: RunManager): void;
  start(): void;
  stop(): Promise<void>;
}

export function createWork({ db, store, team, dataDir, ghPath, claudePath, trashPath, gitBase, others, accounts, apiModels, env = process.env }: WorkDeps): Work {
  const { changes, settings } = team;
  const github = new GitHub({ db, changes, settings, command: ghPath, env });
  const repos = new Repos({ store, github, settings, changes, isComing: (projectId) => clones.coming(projectId) !== null });
  const access = new GitAccess(github, gitBase);
  const pulls = new Pulls({ db, github, access });
  team.connect({ pulls, access, nameAt: (folder) => repos.nameAt(folder) });
  const attachments = new Attachments(db, dataDir);
  const contexts = new Contexts({ db, jobs: team.jobs, changes, attachments });
  const clones: Clones = new Clones({ store, github, access, settings, changes, localOf: (repo) => repos.find(repo), suggestedFolder: () => setup.suggestedFolder() });
  /** With the usual account. */
  const asUsual = () => claudeAs(env ?? process.env, accounts?.vars("claude", accounts.of(null)));
  const setup: Setup = new Setup({ store, github, settings, clones, claude: () => claudeStatus(claudePath, asUsual()) });
  const packages = new Packages((copy, paths) => copies.keepPackages(copy, paths), { of: (copy) => branches.broughtTo(copy), keep: (copy, brought) => branches.keepBrought(copy, brought) });
  const branches: Branches = new Branches({ leaving: async (path) => void (await Promise.all([languages.leave(path), terminals.closeIn(path), previews.closeIn(path), packages.stop(path), runs?.closeIn(path), work.onLeave(path)])), packages, store, access, settings, changes, clones, ticketOf: (threadId) => team.tickets.of(threadId)?.key ?? null, nameFor: (text, signal) => nameBranch(text, { signal, executable: claudePath, env: asUsual(), spent: (dollars) => team.guard.limits.spent("branch name", dollars) }) });
  const setupFrom = new SetupFrom({ store, changes, packages, nameAt: (folder) => repos.nameAt(folder), copiesOf: (projectId) => branches.copies(projectId).filter((c) => c.state === "ready").map((c) => c.path) });
  const asks = new Asks({ db, store, team });
  const elsewhere = new Elsewhere({ store, github, access, branches, settings, dataDir, map: team.repoMap, beside: () => team.beside() });
  // The folder with its long texts can be new since its process began.
  asks.quiet = () => settings.get().noQuestions;
  asks.readable = (threadId, path) => elsewhere.readable(threadId, path) || realPath(path).startsWith(realPath(longTextsOf(dataDir, threadId)) + sep);
  // The guardrails of a repo inside hold for its files, wherever the chat has them.
  team.guard.rootsOf = (path) => {
    const roots = elsewhere.rootsOf(path);
    const rel = roots.map((r) => innerOf(r, path)).find((r) => r !== "");
    return rel === undefined ? roots : [...roots, ...roots.map((r) => join(r, rel)).filter((r) => existsSync(join(r, ".git")))];
  };
  const copyAt = (path: string) => branches.copyAt(path);
  const snapshots = new Snapshots({ store, changes, dataDir, copyAt, innerBase: (folder, rel) => branches.innerBase(folder, rel) });
  const comments = new LineComments(db, changes);
  const files = new ChatFiles(store, copyAt);
  const editing = new Editing({ store, files, changes, trashPath, wrote: (threadId, paths) => snapshots.byUser(threadId, paths) });
  const textSearch = new TextSearches(files, editing);
  const commits = new Commits({ store, files, editing, snapshots, branches, changes });
  const reviews = new Reviews({ commits, files, editing, snapshots, ask: () => team.jobs.asker("commit message", AbortSignal.timeout(90_000)) });
  /** What it is asked with is a chat's folder: a copy, or the repo itself. */
  const pythons = new Pythons(dataDir, (root) => store.getProject(branches.copyAt(root)?.projectId ?? "")?.rootPath ?? root);
  const programs = new Programs(db);
  const terminals: Terminals = new Terminals({ pythonsIn: (folder) => pythons.look(folder), store, files, changes, isCopy: (threadId) => branches.copyAt(store.getThread(threadId)?.worktreePath ?? "") !== null, says: readyText, used: (threadId) => copies.used(threadId) });
  const previews: Previews = new Previews({ db, store, snapshots, changes, dataDir, packages, programs, pythons, fill: (threadId) => branches.fill(threadId) });
  const copies: Copies = new Copies({ db, store, branches, changes, settings, terminals, previews, runs: () => connected() });
  const seldom = new SeldomIgnored((folders) => changes.tell("files", chatsAt(db, folders)));
  const watch = new FolderWatch((_, names) => void seldom.changed(names));
  const languages = new Languages({ folderOf: (threadId) => files.folderOf(threadId), ownOf: (root) => store.getProject(branches.copyAt(root)?.projectId ?? "")?.rootPath ?? root, pythons, dataDir, tell: () => changes.tell("problems") });
  let runs: RunManager | undefined;
  const agentPrograms = new AgentPrograms({ windows: () => knownWindows(store), settings, changes, terminals, ...(others === undefined ? {} : { others }), ...(accounts === undefined ? {} : { accounts }), claudeSignIn: () => claudeSignIn(claudePath), claude: async () => ({ status: await claudeStatus(claudePath, asUsual()), version: await claudeVersion(claudePath) }) });
  if (apiModels) {
    apiModels.changed = () => {
      // Each service has a switch of its own, so all of them together have none.
      if (!settings.get().otherPrograms.includes("api")) agentPrograms.turn("api", true);
      agentPrograms.moved("api");
    };
  }
  const chats: Chats = new Chats({
    offered: agentPrograms,
    store,
    branches,
    clones,
    attachments,
    team,
    dataDir,
    runs: () => connected(),
  });
  const connected = () => {
    if (!runs) throw new Error("connect() comes first");
    return runs;
  };
  const folders = new Folders({ store, chats, elsewhere, branches, settings, repoMap: team.repoMap, dataDir, rulesOf: (projectId, base) => team.rules.forAgents(projectId, false, { byItself: false, base }).text, runs: connected, added: (folder) => team.codeMap.soon(folder) });
  const sessions = new Sessions({ db, store, branches, clones, attachments, team, env, runs: connected, nameAt: (folder) => repos.nameAt(folder) });
  const agreed = new Agreements({ store, chats, runs: connected });
  const plans = new PlanBook({ store, chats, decisions: team.decisions, changes, snapshots, runs: connected });
  const chatNotes = new ChatNotes({ store, agreed, plans, attachments, ticketOf: (threadId) => team.tickets.chats()[threadId] ?? null });
  const work: Work = {
    github,
    repos,
    access,
    pulls,
    clones,
    setup,
    branches,
    copies,
    packages,
    setupFrom,
    attachments,
    contexts,
    asks,
    elsewhere,
    snapshots,
    comments,
    files,
    editing,
    textSearch,
    commits,
    reviews,
    terminals,
    watch,
    languages,
    agentPrograms,
    accounts: accounts ?? null,
    apiModels: apiModels ?? null,
    chats,
    folders,
    sessions,
    agreed,
    chatNotes,
    previews,
    programs,
    onLeave: async () => {},
    plays(threadId, path) {
      const view = files.read(threadId, path);
      return view.state === "text" ? playsOf(files.folderOf(threadId), path, view.text, pythons) : [];
    },
    play(threadId, path, id) {
      const view = files.read(threadId, path);
      return playByHand(files.folderOf(threadId), path, view.state === "text" ? view.text : "", id, pythons);
    },
    pythons,
    plans,
    async getRepo(at, step) {
      const [owner = "", name = ""] = at.split("/");
      const projectId = await clones.use({ host: "github.com", owner, name }, (id) => id);
      const tell = setInterval(() => {
        const now = clones.view(projectId);
        if (now?.step) step?.(`${now.step}${now.percent === null ? "" : `, ${now.percent}%`}`);
      }, 1500);
      try {
        await clones.bring(projectId, AbortSignal.timeout(10 * 60_000));
      } catch (err) {
        await clones.tidy(projectId);
        throw err instanceof AppError ? new OwnToolError(`It could not be fetched. ${err.message} Work from its pages instead and say so.`) : err;
      } finally {
        clearInterval(tell);
      }
      return store.getProject(projectId)!.rootPath;
    },
    connect(r) {
      const first = runs === undefined;
      runs = r;
      if (first) asks.answerWith((threadId, itemId, answer) => connected().answerApproval(threadId, itemId, answer));
    },
    start() {
      previews.recover();
      elsewhere.recover();
      attachments.sweep();
      contexts.sweep();
      repos.start();
      github.start();
      void clones.recover();
      copies.start();
    },
    async stop() {
      repos.stop();
      sessions.stop();
      await sessions.brought();
      watch.stop();
      languages.stop();
      await copies.stop();
      textSearch.stop();
      await previews.close();
      await programs.close();
      await terminals.stop();
      await clones.stop();
      await github.stop();
    },
  };
  return work;
}
