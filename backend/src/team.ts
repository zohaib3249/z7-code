import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readNotHere } from "../../shared/notHere.ts";
import { Artifacts } from "./artifacts/artifacts.ts";
import { longTextsOf } from "./chats/attachments.ts";
import { CHECKLIST_TEXT, OWN_LIST_TEXT } from "./checklist/checklist.ts";
import { registerMemoryMethods } from "./memory/methods.ts";
import { Memory } from "./memory/memory.ts";
import type { CodeMapPlace } from "../../shared/codemap.ts";
import { CodeMap } from "./codemap/codeMap.ts";
import { type MapPlaces, registerCodeMapMethods } from "./codemap/methods.ts";
import { linkChoices, linkedPlaces, withLink } from "./codemap/links.ts";
import { mapPlaces } from "./codemap/places.ts";
import { codeMapText } from "./codemap/tool.ts";
import { PROBLEMS_LINE } from "./language/tool.ts";
import { MEMORY_AT_COMMIT, MEMORY_TEXT } from "./memory/tool.ts";
import { DECISIONS_TEXT } from "./workspace/agreed.ts";
import type { ChatStore } from "./chats/store.ts";
import type { Thread } from "./chats/types.ts";
import type { RepoName } from "../../shared/work.ts";
import { Google, type GoogleClient } from "./google/google.ts";
import { Guard } from "./guardrails/guard.ts";
import { registerGuardMethods } from "./guardrails/methods.ts";
import { Decisions } from "./inbox/decisions.ts";
import { registerDecisionMethods } from "./inbox/methods.ts";
import { Jira } from "./jira/jira.ts";
import { registerJiraMethods } from "./jira/methods.ts";
import { ticketFolderOf, Tickets } from "./jira/tickets.ts";
import { Jobs, type AskClaude } from "./jobs/jobs.ts";
import { RepoNotes } from "./automations/notes.ts";
import { COMMITS, NOTE_AT_COMMIT } from "./automations/tool.ts";
import { Changes } from "./lib/changes.ts";
import { PROGRAMS_LINE } from "./later/programTools.ts";
import { APP_LINE, APP_LOOK_LINE } from "./doing/names.ts";
import { USE_PAGE_LINE } from "./preview/look.ts";
import { WORKFLOWS_LINE } from "./workflows/tool.ts";
import { SERVERS_LINE } from "./servers/tool.ts";
import { LATER_LINE } from "./later/tool.ts";
import { AppError } from "./lib/errors.ts";
import { readOnce } from "./lib/once.ts";
import { MemorySecrets, type Secrets } from "./lib/keychain.ts";
import { recentNotices } from "./notices/notices.ts";
import type { Notice } from "./notices/types.ts";
import { registerRuleMethods } from "./rules/methods.ts";
import { givenOf, pageTitle } from "./rules/given.ts";
import { type OnGitHub, RulesCopy } from "./rules/copy.ts";
import { RepoDocs } from "./rules/docs.ts";
import { NewestRules } from "./rules/newest.ts";
import { innerText } from "./git/inner.ts";
import { RuleNotes, type RulesGiven } from "./rules/notes.ts";
import { RepoUpdates } from "./rules/update.ts";
import { connectedText, GET_REPO_LINE, lookItUpText, OFFER_REPO_LINE, reposText, soloReposText } from "./rules/mapTool.ts";
import { mapView, type MapView } from "./rules/mapView.ts";
import { RepoMap } from "./rules/repoMap.ts";
import { MAX_WITHOUT_REPO, Rules } from "./rules/rules.ts";
import { RuleWriter } from "./rules/writer.ts";
import { touchesOf, type ChangedFile } from "./rules/touches.ts";
import type { Given, Touch } from "./rules/types.ts";
import { registerSettingsMethods } from "./settings/methods.ts";
import { SettingsStore } from "./settings/store.ts";
import { startLine, STARTED_TEXT } from "./providers/agents/tool.ts";
import type { SessionAgent, SessionHelper, SessionOptions, SessionSkills, ToolCall, ToolVerdict } from "./providers/types.ts";
import { Agents } from "./skills/agents.ts";
import { agentForSession, copyPages } from "./skills/forClaude.ts";
import { AgentDrafts } from "./skills/draft.ts";
import { calledAs, SkillFiles } from "./skills/skillFiles.ts";
import { fields, projectOf, registerAgentMethods, textOf } from "./skills/methods.ts";
import { type Checkout, OtherRepos } from "./skills/otherRepos.ts";
import { Places } from "./skills/places.ts";
import { soloAgent, soloMode, soloNoRepoText, soloSkills } from "./skills/solo.ts";
import { providerOf, PROVIDERS } from "../../shared/providers.ts";
import { OTHER_PROGRAMS } from "./providers/others/programs.ts";
import { LEAD, noRepoText, withHelper, withoutRepo } from "./skills/builtin.ts";
import { readText } from "./skills/files.ts";
import { WITHOUT_REPO } from "../../shared/withoutRepo.ts";
import { looksOnly } from "../../shared/modes.ts";
import { SWITCH_LINE, modeText } from "./tools/chatTools.ts";
import type { AgentSnapshot } from "./skills/types.ts";
import { Slack } from "./slack/slack.ts";
import { registerPluginMethods } from "./plugins/methods.ts";
import { Plugins, type Where } from "./plugins/plugins.ts";
import { changingOf, scriptLines, scriptsFor } from "./plugins/scripts.ts";
import { registerToolServerMethods } from "./tools/servers/methods.ts";
import { mayUseRepoSettings } from "./tools/repoSettings.ts";
import { ToolServers } from "./tools/servers/servers.ts";
import type { SessionTool } from "./tools/servers/types.ts";
import { closedFor, INSTALLS_PYTHON, PACKAGES_LINE, PACKAGES_TEXT, setupFolders } from "./workspace/packages.ts";
import { settingsClosed } from "./workspace/settingFiles.ts";
import { scriptsOf, scriptsText } from "./workspace/scripts.ts";
import { foldersText } from "./workspace/folders.ts";
import { LOOKS } from "./workspace/elsewhere.ts";
import { registerTerminalMethods } from "./terminal/methods.ts";
import { TerminalSetup } from "./terminal/setup.ts";
import type { MethodRegistry } from "./ws/methods.ts";

export interface TeamDeps {
  db: DatabaseSync;
  store: ChatStore;
  dataDir: string;
  /** Where tokens are kept. Left out = only in memory, for tests. */
  secrets?: Secrets;
  /** Left out = no questions to Claude, so a test never starts the real one. */
  ask?: AskClaude;
  /** Other addresses than those of Slack and Google. */
  slackBase?: string | undefined;
  googleBase?: string | undefined;
  googleClient?: GoogleClient | null;
}

/** Settings, agents, rules, guardrails and the inbox: everything the chats use but don't own. */
export interface Team {
  changes: Changes;
  settings: SettingsStore;
  decisions: Decisions;
  agents: Agents;
  guard: Guard;
  rules: Rules;
  jira: Jira;
  /** Which ticket a chat is about, and the boards. */
  tickets: Tickets;
  /** Both only to read what the user picks for a message. No agent gets them. */
  slack: Slack;
  google: Google;
  /** The user's own tool servers. */
  tools: ToolServers;
  /** Plugins and skills the user added. */
  plugins: Plugins;
  /** Where a command the user starts beside a chat runs. */
  whereOf(threadId: string): Where;
  /** What Claude does for a page outside of any chat. */
  jobs: Jobs;
  agentDrafts: AgentDrafts;
  ruleWriter: RuleWriter;
  /** First pages about a repo in the rules repo. */
  docs: RepoDocs;
  /** Are its pages still true, and bringing them up to date. */
  updates: RepoUpdates;
  /** What the skills repo has for Claude Code outside of the app. */
  terminal: TerminalSetup;
  /** Changes the rules repo in a copy of its own. */
  rulesCopy: RulesCopy;
  /** What agents wrote down for the next one, until it is merged. */
  notes: RepoNotes;
  /** The repo and branch a chat works on. Null = not on GitHub, or no branch yet. */
  placeOf(threadId: string): Promise<{ repo: RepoName; branch: string } | null>;
  /** How many automations are on, as counted on their page: drafting replies has its own switch. */
  automationsOn(): number;
  /** Once, when GitHub is there. */
  connect(github: OnGitHub): void;
  /** What stands where in the code, for agents. */
  codeMap: CodeMap;
  /** The folders a chat's map can show. */
  codeFolders: MapPlaces;
  /** What agents made to look at. */
  artifacts: Artifacts;
  /** Facts kept for later chats. */
  memory: Memory;
  skillFiles: SkillFiles;
  repoMap: RepoMap;
  /** The page about how the repos hang together. */
  mapView: () => MapView;
  /** Where the code of a repo of the rules repo is on this computer. */
  folderOf: (repo: string) => string | null;
  /** Repos on this computer that are not in the list. */
  beside: () => Checkout[];
  notices(): Notice[];
  /** What the agent, the rules and the settings add to this chat's next message. */
  skillsFor(thread: Thread): SessionSkills;
  /** Its agent may start others with a model of another program than Claude. */
  startsElsewhere(skills: SessionSkills | undefined): boolean;
  /** The same for an agent of the chat that works as a process of its own, with a model of any program. */
  skillsOfHelper(thread: Thread, name: string, model: string): { /** Checked as one of this one's list. */ main: SessionAgent; helper: SessionHelper; skills: SessionSkills };
  /** What this chat was given, by name: rules, pages, skills, helpers and connected repos. */
  given(threadId: string): Given;
  /** The same for a chat that doesn't exist yet. `agent` null = the team, as in `skillsFor`. */
  givenFor(projectId: string, agent: string | null): Given;
  /** "Ledger of web-shop" when a file an agent opens is one of the rules or pages. */
  pageTitle(projectId: string | null, path: string): string | null;
  /** What of a change other repos use too. `patch` = its diff, as Git writes it. */
  touches(projectId: string, files: readonly ChangedFile[]): Touch[];
  /** The rules, pages and skills that were handed to an agent with a call, by name. `stopped` = before it could change the file. */
  rulesGiven(callId: string): RulesGiven | null;
  /** The skills a message seems to be about, for Claude. Empty = none. */
  skillsNamed(threadId: string, text: string, open: SessionSkills["openSkill"]): string;
  /** The main agent wants to end, and changed files without the skill for them. Once for each. */
  skillsUnread(threadId: string): string | null;
  /** Told by the parts of the app that are made later. */
  has: { workflows(projectId: string): boolean; servers(): boolean };
  /** Claude has a chat no longer in full view. */
  shortened(threadId: string): void;
  /** Before every tool call of every chat. */
  check(opts: SessionOptions, call: ToolCall): ToolVerdict | Promise<ToolVerdict>;
  /** Call once at start-up, before anything runs. */
  recover(): void;
  /** Colleagues' changes of the team rules repo. */
  newest: NewestRules;
  /** Ends what Claude does outside of the chats. */
  close(): void;
}

const NO_CLAUDE: AskClaude = async () => {
  throw new AppError("internal", "Claude is not available here.");
};

/** `index.md` of the skills repo. Empty = it has none that can be read. */
function startPage(root: string): string {
  try {
    return readText(join(root, "index.md")) ?? "";
  } catch {
    return "";
  }
}


const freeOf = ({ all, secrets }: { all: boolean; secrets: boolean }) => (all ? { free: "all" as const } : secrets ? { free: "secrets" as const } : {});

/** The user's own tools: each may be several, with this in front. */
const toolLine = (t: SessionTool) => `mcp__${t.name}__…, a tool of the user${t.about ? `: ${t.about}` : ""}`;

/** For a chat that has no copy of its own. */
const OWN_FOLDER_TEXT = `# You work in the user's own folder
There is no separate copy: what you change is what the user has open in their editor. Look at \`git status\` and the branch before your first change.
- On the main branch make a branch here first (\`git switch -c <short-name>\`). On another one go on there; ask if the job is clearly about something else.
- What is not committed is the user's: don't commit, stash, undo or format it, and ask before you change the same lines. Commit only files you changed, by name.
- No worktree and no second clone.`;

export function createTeam({ db, store, dataDir, secrets = new MemorySecrets(), ask = NO_CLAUDE, slackBase, googleBase, googleClient = null }: TeamDeps): Team {
  const changes = new Changes();
  const settings = new SettingsStore(db, changes, dataDir);
  const decisions = new Decisions(db, changes);
  const places = new Places({ store, settings, dataDir });
  const agents = new Agents(places, changes);
  const rules = new Rules(places, changes);
  
  const guard = new Guard({ db, store, settings, changes, dataDir });
  const jira = new Jira(db, secrets, changes);
  const tickets = new Tickets(db, jira, changes, dataDir);
  const slack = new Slack(db, secrets, changes, slackBase);
  const google = new Google(db, secrets, changes, googleBase, googleClient);
  const tools = new ToolServers(db, secrets, settings, changes);
  const repoMap = new RepoMap(places);
  const plugins = new Plugins({ db, tools, secrets, changes, dataDir });
  agents.ofPlugins = () => plugins.agentFiles();
  const skillFiles = new SkillFiles(places, repoMap, plugins);
  const notes = new RuleNotes(rules, skillFiles, store);
  const jobs = new Jobs(db, changes, guard.limits, ask);
  const agentDrafts = new AgentDrafts({ agents, places, jobs });
  const ruleWriter = new RuleWriter({ rules, agents, places, jobs });
  let online: OnGitHub | undefined;
  const github = () => {
    if (!online) throw new AppError("conflict", "GitHub is not connected. Sign in under Settings.");
    return online;
  };
  const rulesCopy = new RulesCopy({ places, dataDir, github });
  const newest = new NewestRules({ copy: rulesCopy, changes, folder: () => settings.get().teamRepo, access: () => github().access });
  const repoNotes = new RepoNotes({ db, changes, copy: rulesCopy, root: () => places.all(null).find((p) => p.place === "team")?.root ?? null });
  const docs = new RepoDocs({ places, jobs, copy: rulesCopy, nameAt: (folder) => github().nameAt(folder) });
  ruleWriter.lastPulls = async (projectId) => {
    const { pulls, access, nameAt } = github();
    const name = await nameAt(places.repo(projectId));
    if (!name) throw new AppError("conflict", "This repo is not on GitHub, so it has no pull requests.");
    const mine = access.accountsFor(name).map((a) => a.toLowerCase());
    return Promise.all((await pulls.lastMerged(name)).map(async (pull) => ({ pull, comments: (await pulls.comments({ ...name, number: pull.number })).filter((c) => c.text !== "" && !mine.includes(c.author.toLowerCase())) })));
  };
  const artifacts = new Artifacts({ db, chats: store, changes });
  const memory = new Memory({ db, store, changes });
  const codeMap = new CodeMap({ file: join(dataDir, "codemap.db"), isOn: () => settings.get().codeMap, repos: () => store.listProjects().filter((p) => p.id !== WITHOUT_REPO).map((p) => ({ title: p.title, path: p.rootPath })), tell: () => changes.tell("codemap") });
  changes.listen((what) => what === "settings" && codeMap.switched());
  const skillCopies = join(dataDir, "skill-copies");
  agents.skillsIn = (projectId) => skillFiles.used(projectId).map((s) => s.name);
  guard.agentsOf = (projectId) =>
    agents
      .list(projectId)
      .agents.filter((a) => a.used && a.place !== "builtin")
      .flatMap((row) => {
        const a = agents.get(projectId, row);
        return a.never.length + a.ask.length === 0 ? [] : [{ ...a, href: `/skills/agents/${encodeURIComponent(projectId ?? "all")}/${row.place}/${encodeURIComponent(row.name)}` }];
      });
  guard.testAs = (projectId, name) => {
    const as = (s: AgentSnapshot) => agentForSession(s, { copies: join(dataDir, "agent-copies"), rules: "", toolsOf: (agent) => (projectId === null ? [] : tools.forChat(projectId, agent).map((t) => t.name)) }).agent!;
    const lead = as(agentOf(projectId, null));
    return name === LEAD ? { agent: lead, helper: null } : lead.helpers.some((h) => h.name === name) ? { agent: lead, helper: name } : { agent: as(agents.snapshot(projectId, name)), helper: null };
  };
  /** Without skills a chat still works; it must not fail on them. */
  const pluginFor = (projectId: string | null, byItself: boolean) => {
    try {
      return skillFiles.plugin(projectId, skillCopies, byItself);
    } catch (err) {
      console.error("the skills could not be copied for Claude", err);
      return null;
    }
  };
  const otherRepos = new OtherRepos({ agents, rules, skillFiles, roots: () => store.listProjects().map((p) => p.rootPath), workingFolder: () => settings.get().workingFolder, teamRepo: () => settings.get().teamRepo, githubOf: (repo) => repoMap.whole().repos.find((r) => r.name.toLowerCase() === repo.toLowerCase())?.github ?? null });
  /**
   * The main agent answers where nobody else was picked. It is made anew each time, also in chats that began with an
   * older one: its team is what the rules repo says now, with the agents of the connected repos.
   */
  const agentOf = (projectId: string | null, picked: unknown): AgentSnapshot => {
    const saved = picked as AgentSnapshot | null;
    if (saved !== null && saved.name !== LEAD) return withHelper(saved);
    const lead = agents.snapshot(projectId, LEAD);
    return withHelper({ ...lead, helpers: [...lead.helpers, ...otherRepos.helpers(repoMap.of(projectId).neighbours)] });
  };
  /** It has no repo and may change things all the same. Not where the user picked a way that only looks. */
  const opensIn = (chat: Thread) => chat.projectId === WITHOUT_REPO && guard.free.all && !looksOnly(chat.mode);
  /** What a chat without a repo knows of all of them. Null = there is no skills repo, so it is only a chat. */
  const allRepos = () => {
    const root = places.all(null).find((p) => p.place === "team")?.root;
    if (root === undefined) return null;
    const { workingFolder } = settings.get();
    const { repos, broken } = repoMap.whole();
    const code = repos.flatMap((r) => otherRepos.folderOf(r.name) ?? (workingFolder === null || r.github === null ? [] : join(workingFolder, r.github.split("/").at(-1)!)));
    return { root, repos, broken, code, start: startPage(root) };
  };
  const given = (projectId: string, snapshot: AgentSnapshot): Given => {
    const all = places.all(projectId);
    return givenOf({ projectId, list: rules.list(projectId), told: rules.told(projectId), skills: skillFiles.list(projectId), agents: agents.list(projectId), snapshot, map: repoMap.of(projectId), away: readNotHere(projectId) !== null, unknown: all.some((p) => p.place === "team") && !all.some((p) => p.place === "teamRepo") });
  };
  const updates = new RepoUpdates({ jobs, copy: rulesCopy, map: repoMap, notes: repoNotes, folderOf: (repo) => otherRepos.folderOf(repo) });
  agents.draftOf = (id) => agentDrafts.jobResult(id);
  const has: Team["has"] = { workflows: () => false, servers: () => false };
  /** Agents that the user gave a model of another program. */
  const elsewhere = (agent: { helpers: readonly Pick<SessionHelper, "name" | "model">[] }) => agent.helpers.filter((h) => h.model !== null && providerOf(h.model) !== "claude");
  const startsElsewhere = (agent: { helpers: readonly Pick<SessionHelper, "name" | "model">[] }) => agent.helpers.length > 0 && (settings.get().otherPrograms.length > 0 || elsewhere(agent).length > 0);
  const me: Team = {
    jobs,
    agentDrafts,
    ruleWriter,
    docs,
    updates,
    terminal: new TerminalSetup({ dataDir, root: () => places.all(null).find((p) => p.place === "team")?.root ?? null }),
    rulesCopy,
    newest,
    notes: repoNotes,
    placeOf: async (threadId) => {
      const thread = store.getThread(threadId);
      const root = thread && store.getProject(thread.projectId)?.rootPath;
      if (!thread?.branch || !root) return null;
      const repo = await github().nameAt(root);
      return repo ? { repo, branch: thread.branch } : null;
    },
    automationsOn: () => (db.prepare("SELECT COUNT(*) AS n FROM automations WHERE enabled = 1 AND id <> 'mention'").get() as { n: number }).n,
    connect: (g) => {
      online = g;
    },
    artifacts,
    memory,
    codeMap,
    codeFolders: {
      places: (threadId) => mapPlaces(store, settings.get().codeLinks, threadId),
      linked: (threadId, folder) => linkedPlaces(store, settings.get().codeLinks, threadId, folder),
      choices: (places) => linkChoices(store, places),
      link: (folder, to) => void settings.update({ codeLinks: withLink(settings.get().codeLinks, folder, to) }),
    },
    skillFiles,
    repoMap,
    mapView: () => readOnce(() => mapView({ map: repoMap, teamRepo: settings.get().teamRepo, agents, skillFiles, folderOf: (repo) => otherRepos.folderOf(repo), projects: store.listProjects() })),
    folderOf: (repo) => otherRepos.folderOf(repo),
    beside: () => otherRepos.beside(),
    given: (threadId) => readOnce(() => {
      const thread = store.getThread(threadId);
      if (!thread) throw new AppError("not_found", "This chat is not there any more.");
      if (thread.projectId === WITHOUT_REPO) {
        const list = rules.list(null);
        const team = allRepos();
        const known = givenOf({ projectId: "all", list: { ...list, rules: list.rules.filter((r) => r.when === "always") }, told: rules.told(null).map((r) => ({ ...r, inView: r.inView && r.text.length <= MAX_WITHOUT_REPO })), skills: team ? skillFiles.list(null) : { skills: [], broken: [] }, agents: agents.list(null), snapshot: withoutRepo(agentOf(null, thread.agentSnapshot), opensIn(thread)), map: { facts: null, neighbours: (team?.repos ?? []).map((r) => ({ ...r, through: [], gives: [], takes: [], same: [] })), broken: team?.broken ?? [] }, away: false, unknown: false });
        if (team && team.repos.length > 0) known.items.push({ kind: "page", title: "Start page of the skills repo", about: "All repos, and how they fit together", when: "Known from the start", href: null, warning: null });
        return known;
      }
      return given(thread.projectId, agentOf(thread.projectId, thread.agentSnapshot));
    }),
    givenFor: (projectId, agent) => readOnce(() => given(projectId, agentOf(projectId, agent === null || agent === LEAD ? null : agents.snapshot(projectId, agent)))),
    touches: (projectId, files) => touchesOf(repoMap.of(projectId).neighbours, files),
    pageTitle: (projectId, path) => pageTitle(places, projectId, path),
    notices: () => recentNotices(db),
    jira,
    tickets,
    slack,
    google,
    tools,
    plugins,
    whereOf: (threadId) => {
      const thread = store.getThread(threadId);
      if (!thread) throw new AppError("not_found", "This chat is not there any more.");
      if (thread.projectId === WITHOUT_REPO) return { folder: null };
      const folder = thread.worktreePath ?? (thread.workspaceKind === "new" ? null : (store.getProject(thread.projectId)?.rootPath ?? null));
      if (folder === null || !existsSync(folder)) throw new AppError("conflict", "The folder of this chat is not there yet. Send a message first, then try again.");
      return { folder, closed: guard.closed(thread, null) };
    },
    changes,
    settings,
    decisions,
    agents,
    guard,
    rules,
    startsElsewhere: (skills) => skills?.agent != null && startsElsewhere(skills.agent),
    skillsOfHelper: (chat, name, model) => {
      const snapshot = chat.projectId === WITHOUT_REPO ? withoutRepo(agentOf(null, chat.agentSnapshot), opensIn(chat)) : agentOf(store.getProject(chat.projectId) ? chat.projectId : null, chat.agentSnapshot);
      const one = snapshot.helpers.find((h) => h.name === name);
      if (!one) throw new AppError("not_found", `There is no agent “${name}” in this chat.`);
      const whole = me.skillsFor({ ...chat, model });
      const main = whole.agent!;
      const helper = main.helpers.find((h) => h.name === name);
      if (providerOf(model) === "claude" && helper) {
        // What Claude Code tells one that it starts itself.
        const { uses, tools: own, never, ask } = helper;
        const agent: SessionAgent = { name, title: helper.title, uses, tools: own, never, ask, helpers: [], ...(main.servers ? { servers: true } : {}) };
        return { main, helper, skills: { ...whole, agent, instructions: helper.startsText === undefined ? helper.prompt : helper.prompt.replace(helper.startsText, "You start no other agents."), notes: whole.notes === true && uses.includes("change") && uses.includes("commands"), worksIn: main.addsFolders === true } };
      }
      if (!helper) throw new AppError("conflict", `“${one.title}” looks in another repo, and only Claude's models can do that here.`);
      const { agent, ...skills } = me.skillsFor({ ...chat, model, mode: null, agentType: name, agentSnapshot: { ...one, helpers: [], alone: true } });
      return { main, helper, skills: { ...skills, agent: { ...agent!, helpers: [] }, instructions: `${skills.instructions}\n\n${STARTED_TEXT}` } };
    },
    skillsFor: (chat) => readOnce(() => {
      const opens = opensIn(chat);
      const thread: Thread = opens ? { ...chat, interactionMode: "default" } : chat;
      notes.newMessage(thread.id, thread.claudeSessionId);
      const projectId = store.getProject(thread.projectId) ? thread.projectId : null;
      const noRepo = thread.projectId === WITHOUT_REPO;
      const team = noRepo ? allRepos() : null;
      const known = team !== null && team.repos.length > 0;
      // Without code only the rules that always hold make sense.
      const project = store.getProject(thread.projectId);
      // The first message has just made it.
      const folder = noRepo ? null : (store.getThread(thread.id)?.worktreePath ?? project?.rootPath ?? null);
      const byItself = project !== null && folder !== null && mayUseRepoSettings(project, folder);
      const told = rules.forAgents(projectId, noRepo, { byItself, base: folder });
      const plugin = pluginFor(projectId, byItself);
      const usable = plugin === null && !byItself ? [] : skillFiles.used(projectId);
      // Files of a plugin that its skills name.
      const pluginFolders = plugins.sources().map((p) => p.root);
      const picked = noRepo ? withoutRepo(agentOf(null, thread.agentSnapshot), opens) : agentOf(projectId, thread.agentSnapshot);
      // Settings can put every helper on another model, like Codex: then Claude's own Agent tool doesn't have them and they start through start_agents.
      const helpersModel = settings.get().helpersModel;
      const snapshot = helpersModel === null ? picked : { ...picked, helpers: picked.helpers.map((h) => (h.model === null ? { ...h, model: helpersModel } : h)) };
      const toolsOf = (agent: string) => tools.forChat(thread.projectId, agent);
      // The process holds the tools of the chat's agent and of its helpers; each only gets to use its own.
      const all = [...new Map([snapshot, ...snapshot.helpers].flatMap((a) => toolsOf(a.name)).map((s) => [s.id, s])).values()];
      const extras = plugins.forChat(thread.interactionMode === "plan");
      const usesOf = (name: string) => [snapshot, ...snapshot.helpers].find((a) => a.name === name)?.uses ?? [];
      // Only where there are pages to put them in, and only for an agent that commits.
      const takesNotes = thread.interactionMode !== "plan" && snapshot.uses.includes("commands") && places.all(projectId).some((p) => p.place === "teamRepo");
      const { neighbours } = repoMap.of(projectId);
      // Its helpers too, except in chats an automation began: nobody is watching there.
      const watched = (store.startedBy(thread.id) ?? "user") === "user";
      const gives = !noRepo && snapshot.uses.includes("change") && thread.interactionMode !== "plan" && thread.partOf === null;
      const list = store.partsOf(thread.id).flatMap((id) => store.getThread(id) ?? []).map((t) => `${store.getProject(t.projectId)?.title ?? t.title}${t.branch === null ? "" : ` (branch ${t.branch})`}: ${t.worktreePath ?? "its folder is not there yet"}${t.workspaceKind === "existing" && t.projectId !== WITHOUT_REPO ? ", the user's own folder" : ""}`);
      const fetches = noRepo || snapshot.uses.includes("read");
      const { workingFolder } = settings.get();
      // Tickets it looks up during the answer land in there too.
      if (jira.connected()) mkdirSync(ticketFolderOf(dataDir, thread.id), { recursive: true, mode: 0o700 });
      const added = [longTextsOf(dataDir, thread.id), ticketFolderOf(dataDir, thread.id)].filter((f) => existsSync(f));
      // Where a repo that is not here goes when Claude gets it during the answer.
      const comes = !fetches || workingFolder === null ? [] : neighbours.filter((n) => n.github !== null && otherRepos.folderOf(n.name) === null).map((n) => join(workingFolder, n.github!.split("/").at(-1)!)).filter((f) => !existsSync(f));
      // A copy works with the Python packages of the user's own folder and must not change them.
      const from = thread.workspaceKind === "new" ? store.getProject(thread.projectId) : null;
      const owns = from ? setupFolders(from) : [];
      const theirs = owns.flatMap(closedFor);
      const kept = owns.flatMap(settingsClosed);
      const program = providerOf(thread.model);
      const scripts = project !== null && !noRepo && thread.interactionMode !== "plan" && snapshot.uses.includes("commands") ? scriptsOf(dataDir, project) : null;
      const mapText = noRepo || !snapshot.uses.includes("read") ? "" : codeMapText(codeMap.startText(thread.id, folder, project?.rootPath ?? null));
      if (program !== "claude") {
        // It has no tool that lists skills, and does not load `.claude` for us: it reads the copies.
        const copies = byItself ? pluginFor(projectId, false) : plugin;
        const pages = copyPages(snapshot, join(dataDir, "agent-copies"));
        const solo = soloAgent(snapshot, soloMode(thread.mode), [OWN_LIST_TEXT, gives ? foldersText(list) : "", told.text, scripts === null ? "" : scriptsText(scripts), noRepo ? soloNoRepoText(opens) : "", known ? soloReposText(team.root) : "", soloSkills(copies, usable), folder === null ? "" : innerText(folder), theirs.length > 0 ? PACKAGES_LINE : "", !noRepo && thread.workspaceKind === "existing" && thread.interactionMode !== "plan" ? OWN_FOLDER_TEXT : "", mapText, memory.startText(thread), tickets.textFor(thread.id)], pages);
        const held = guard.closed(thread, solo.agent, [], OTHER_PROGRAMS.find((p) => p.id === program)?.asks === true);
        // Its process reaches only what it is given at the start: like Claude it may read the user's other repos, and where a repo it gets lands.
        const repos = fetches ? [...store.listProjects().flatMap((p) => (p.id === WITHOUT_REPO ? [] : [p.rootPath])), ...comes, join(dataDir, LOOKS, thread.id)] : [];
        const folders = [...(copies === null ? [] : [copies]), ...(pages === null ? [] : [pages]), ...pluginFolders, ...told.readFolders, ...(team ? [team.root, ...team.code] : []), ...theirs.flatMap((c) => (c.how === "run" ? [] : [c.path])), ...added, ...repos];
        const works = store.partsOf(thread.id).flatMap((id) => store.getThread(id)?.worktreePath ?? []);
        return { ...solo, plugin: null, ...(scripts === null ? {} : { scripts }), readFolders: [...new Set(folders.flatMap((f) => (existsSync(f) ? [f, realpathSync(f)] : [f])))], ...(works.length === 0 ? {} : { workFolders: works }), ownSettings: false, tools: [], jira: jira.connected() && [snapshot, ...snapshot.helpers].some((a) => a.uses.includes("jira")), notes: takesNotes, worksIn: gives, map: true, fetches, openSkill: copies === null ? {} : Object.fromEntries(usable.map((s) => [s.name, `read ${join(copies, "skills", s.name, "SKILL.md")}`])), closed: { ...held, rules: [...held.rules, ...theirs, ...kept] }, ...freeOf(guard.free), ...(noRepo ? { noRepo } : {}), ...(opens ? { opens } : {}) };
      }
      const agent = agentForSession(snapshot, {
        copies: join(dataDir, "agent-copies"),
        rules: [told.text, scripts === null ? "" : scriptsText(scripts), theirs.length > 0 ? PACKAGES_LINE : "", folder === null ? "" : innerText(folder)].filter(Boolean).join("\n\n"),
        connected: known ? reposText(team.root) : neighbours.length > 0 ? connectedText(neighbours) : "",
        ticket: tickets.textFor(thread.id),
        mode: modeText(thread.mode, !watched, noRepo && !opens),
        nowhere: noRepo ? noRepoText(known, opens) : "",
        place: noRepo ? null : thread.workspaceKind === "existing" ? "own" : "copy",
        changing: !noRepo && thread.workspaceKind === "existing" && thread.interactionMode !== "plan" ? OWN_FOLDER_TEXT : "",
        ...(gives ? { gives: { text: foldersText(list), helpers: watched } } : {}),
        lead: [DECISIONS_TEXT, MEMORY_TEXT, memory.startText(thread), noRepo && !opens ? "" : CHECKLIST_TEXT, known ? lookItUpText(team.root, team.start, fetches) : ""].filter(Boolean).join("\n\n"),
        // In a repo it stands with the folders already.
        codeMap: codeMap.isOn() ? mapText : null,
        readTools: noRepo ? (fetches ? [GET_REPO_LINE] : []) : [PROBLEMS_LINE],
        leadTools: [...(startsElsewhere(snapshot) ? [startLine(elsewhere(snapshot))] : []), ...(thread.mode !== null && watched ? [SWITCH_LINE] : []), ...((store.startedBy(thread.id) ?? "user") === "user" ? [APP_LINE, LATER_LINE, ...(!noRepo && snapshot.uses.includes("commands") && thread.interactionMode !== "plan" ? [PROGRAMS_LINE] : [])] : [APP_LOOK_LINE]), ...(!noRepo && (thread.mode === "debug" || thread.mode === "auto") && snapshot.uses.includes("commands") && thread.interactionMode !== "plan" ? [USE_PAGE_LINE] : []), ...(noRepo ? [OFFER_REPO_LINE] : snapshot.uses.includes("commands") && has.workflows(thread.projectId) ? [WORKFLOWS_LINE] : []), ...((noRepo || snapshot.uses.includes("commands")) && has.servers() ? [SERVERS_LINE] : [])],
        helperTools: (uses) => (noRepo ? [] : [...(uses.includes("read") ? [APP_LOOK_LINE] : []), ...(uses.includes("commands") && thread.interactionMode !== "plan" && has.workflows(thread.projectId) ? [WORKFLOWS_LINE] : []), ...(uses.includes("commands") && has.servers() ? [SERVERS_LINE] : [])]),
        notes: takesNotes,
        toolLines: (name) => [...toolsOf(name).map(toolLine), ...scriptLines(extras, usesOf(name))],
        toolsOf: (name) => [...toolsOf(name).map((s) => s.name), ...scriptsFor(extras, usesOf(name))],
        skills: usable,
        byItself,
      });
      const held = guard.closed(thread, agent.agent, tools.list().servers.flatMap((s) => (s.kind === "program" && all.some((t) => t.id === s.id) ? [s.command, ...s.args] : [])));
      const closed = { ...held, rules: [...held.rules, ...theirs, ...kept] };
      return {
        ...agent,
        ...(scripts === null ? {} : { scripts }),
        agent: { ...agent.agent!, ...(noRepo ? { servers: true } : {}), ...(known ? { repos: team.code } : {}), ...(changingOf(extras).length > 0 ? { changing: changingOf(extras) } : {}) },
        ...(extras.length > 0 ? { plugins: extras } : {}),
        plugin,
        ...(settings.get().shortenAt === null ? {} : { shortenAt: settings.get().shortenAt! }),
        // Also where they really are: Claude Code follows links before it looks if it may read something.
        readFolders: [...new Set([...agent.readFolders, ...pluginFolders, ...told.readFolders, ...(team ? [team.root, ...team.code] : []), ...comes, ...theirs.flatMap((c) => (c.how === "run" ? [] : [c.path])), ...added].flatMap((f) => (existsSync(f) ? [f, realpathSync(f)] : [f])))],
        openSkill: Object.fromEntries(usable.map((s) => [s.name, `open the skill ${calledAs(s, byItself)} with the Skill tool`])),
        ownSettings: settings.get().ownClaudeSettings,
        tools: all,
        jira: jira.connected() && [snapshot, ...snapshot.helpers].some((a) => a.uses.includes("jira")),
        ...(closed.rules.length === 0 && !closed.free ? {} : { closed }),
        ...freeOf(guard.free),
        notes: takesNotes,
        worksIn: gives,
        map: true,
        fetches,
        ...(noRepo ? { noRepo } : {}),
        ...(opens ? { opens } : {}),
      };
    }),
    rulesGiven: (callId) => notes.handed(callId),
    skillsNamed: (threadId, text, open) => notes.named(threadId, text, open),
    skillsUnread: (threadId) => notes.unread(threadId),
    has,
    shortened: (threadId) => notes.forget(threadId),
    check: (opts, call) => {
      const verdict = guard.forProvider(opts.threadId, call, opts.skills?.agent ?? null);
      if (verdict.decision === "block" || providerOf(opts.model.model) !== "claude") return verdict;
      const agent = opts.skills?.agent ?? null;
      const fits = notes.task(opts.threadId, call, agent, opts.skills?.openSkill);
      if (opts.interactionMode === "plan" && call.helper !== "reviewer") return fits === "" ? verdict : { ...verdict, note: fits };
      const unread = call.tool === "SubagentHandback" && call.helperId !== undefined ? notes.unread(opts.threadId, call.helperId, agent?.helpers.find((h) => h.name === call.helper)?.title) : null;
      if (unread !== null) return { decision: "block", reason: unread };
      const given = notes.before(opts.threadId, call, agent);
      if (given !== null && "decision" in given) return fits === "" ? given : { ...given, reason: `${given.reason}\n\n${fits}` };
      // Said with the command that needs it, not to everybody from the start.
      const packages = call.tool === "Bash" && INSTALLS_PYTHON.test(String(call.input.command ?? "")) && opts.skills?.instructions.includes(PACKAGES_LINE) ? PACKAGES_TEXT : null;
      const pages = opts.skills?.notes && call.tool === "Bash" && COMMITS.test(String(call.input.command ?? "")) && !repoNotes.hasFrom(opts.threadId) && notes.first(opts.threadId, call, "commit") ? NOTE_AT_COMMIT : null;
      const learned = call.helper === null && opts.interactionMode !== "plan" && call.tool === "Bash" && COMMITS.test(String(call.input.command ?? "")) && !memory.hasFrom(opts.threadId) && notes.first(opts.threadId, call, "memory") ? MEMORY_AT_COMMIT : null;
      const note = [fits, given?.note, packages, pages, learned].filter(Boolean).join("\n\n");
      return note === "" ? verdict : { ...verdict, note };
    },
    recover: () => {
      // No chat runs yet, and each makes its own again.
      rmSync(skillCopies, { recursive: true, force: true });
      rulesCopy.sweep();
      decisions.recover();
      artifacts.recover();
      jobs.recover();
    },
    close: () => {
      newest.stop();
      plugins.close();
      jobs.close();
    },
  };
  return me;
}

export function registerTeamMethods(registry: MethodRegistry, team: Team): void {
  registerMemoryMethods(registry, team.memory);
  registerCodeMapMethods(registry, team.codeMap, team.codeFolders);
  registerSettingsMethods(registry, team.settings);
  registerDecisionMethods(registry, team.decisions, team.automationsOn);
  registerAgentMethods(registry, team.agents, team.agentDrafts);
  registry.register("skills.list", (params) => team.skillFiles.list(projectOf(fields(params).projectId)));
  registry.register("given.get", (params) => team.given(textOf(fields(params).threadId)));
  registry.register("given.preview", (params) => {
    const { projectId, agent } = fields(params);
    return team.givenFor(textOf(projectId), agent === null ? null : textOf(agent));
  });
  registry.register("jobs.stop", (params) => {
    team.jobs.stop(textOf(fields(params).id));
    return {};
  });
  registry.register("jobs.forget", (params) => {
    team.jobs.forget(textOf(fields(params).id));
    return {};
  });
  registerGuardMethods(registry, team.guard);
  registry.register("rules.newest", () => team.newest.view());
  registry.register("rules.getNewest", () => team.newest.get());
  registerRuleMethods(registry, team.rules, team.ruleWriter, team.docs, team.mapView, team.updates);
  registerTerminalMethods(registry, team.terminal, team.changes);
  registerJiraMethods(registry, team.jira);
  registerToolServerMethods(registry, team.tools);
  registerPluginMethods(registry, team.plugins, team.whereOf);
  registry.register("notices.list", () => ({ notices: team.notices() }));
  // An agent in a chat can run commands; what the user decides must come from the page.
  registry.onlyPage("decision.answer", "settings.update", "guardrails.save", "guardrails.remove", "agents.save", "rules.save", "tools.save", "tools.turn", "jira.connect", "automations.turn", "automations.save", "automations.run", "repos.update", "repos.sendUpdate", "chat.connect", "chat.disconnect");
}
