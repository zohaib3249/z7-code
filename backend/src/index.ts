import { asksAtEnd } from "./runs/noQuestions.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { providerOf, setUpKey } from "../../shared/providers.ts";
import { claudeAs } from "./accounts/homes.ts";
import { SentPrompts } from "./chats/sentPrompts.ts";
import { Accounts } from "./accounts/accounts.ts";
import { claudeStatus } from "./providers/claude/status.ts";
import { createChatBus } from "./chats/bus.ts";
import { ChatContexts } from "./chats/context.ts";
import { ChatStore } from "./chats/store.ts";
import { StreamBuffer } from "./chats/streamBuffer.ts";
import { createAutomations } from "./automations/automations.ts";
import { ownClient } from "./google/google.ts";
import { Auto, both, withAuto } from "./auto/auto.ts";
import { Switches } from "./auto/switches.ts";
import { directTool } from "./tools/direct.ts";
import { Checklist } from "./checklist/checklist.ts";
import { Doing } from "./doing/doing.ts";
import { APP_DO } from "./doing/names.ts";
import { appTools } from "./doing/tools.ts";
import { pullKey } from "./automations/store.ts";
import { startFrameServer } from "./artifacts/frame.ts";
import { repoFile } from "./artifacts/repoFile.ts";
import { ARTIFACTS_SERVER, artifactTools } from "./artifacts/tool.ts";
import { Computer } from "./computer/computer.ts";
import { caffeinate, pretend, stayAwakeWindows } from "./computer/awake.ts";
import { pretendLid, realLid, windowsLid } from "./computer/lid.ts";
import { noNewCopy, takesRoom } from "./computer/room.ts";
import { realSenses, sensesFrom } from "./computer/senses.ts";
import { readConfig } from "./config.ts";
import { Databases } from "./database/databases.ts";
import { aroundFrom } from "./database/find/around.ts";
import { Devices } from "./link/devices.ts";
import { HELPER } from "./link/helper.ts";
import { Kube } from "./database/kube/kube.ts";
import { answerDesktop, tellDesktop, inApp } from "./desktop.ts";
import { AppError } from "./lib/errors.ts";
import { endAway } from "./lib/away.ts";
import { endAll } from "./lib/exec.ts";
import { clockIs } from "../../shared/clock.ts";
import { looksOnly } from "../../shared/modes.ts";
import { twelveHours } from "./lib/clockSetting.ts";
import { Keychain } from "./lib/keychain.ts";
import { lockAround, SAVED_SIGN_INS, SIGN_IN_KEY } from "./lib/lock.ts";
import { onlyOne } from "./lib/onlyOne.ts";
import { quitOnSignals } from "./lib/quit.ts";
import { Backups, openWithBackups } from "./db/backups.ts";
import { Extensions } from "./extensions/extensions.ts";
import { Version, versionHere } from "./version/version.ts";
import { askClaude } from "./providers/claude/ask.ts";
import { ChatNames } from "./chats/nameChat.ts";
import { askUsage } from "./limits/ask.ts";
import { roomOf, type Rooms } from "./limits/room.ts";
import { LimitSwitch } from "./limits/switch.ts";
import { planLimitsTool } from "./limits/tool.ts";
import { OtherLimits } from "./limits/others.ts";
import { Stops } from "./limits/stops.ts";
import { ApiConnections } from "./providers/api/connections.ts";
import { type Given, givenFrom } from "./providers/others/ownTools.ts";
import { OtherPrograms } from "./providers/others/provider.ts";
import { asStartedBy, WithAgents } from "./providers/agents/withAgents.ts";
import { forStarted } from "./providers/agents/tool.ts";
import { ProviderRouter } from "./providers/router.ts";
import { ClaudeProvider } from "./providers/claude/provider.ts";
import { cutBefore } from "./providers/claude/resume.ts";
import { Laters } from "./later/laters.ts";
import { programTools } from "./later/programTools.ts";
import { asCommand, Running, START_PROGRAM } from "./later/running.ts";
import { laterTool } from "./later/tool.ts";
import { scriptServer } from "./plugins/scripts.ts";
import { createToolbox } from "./providers/claude/toolbox.ts";
import type { SessionOptions, SessionSkills, ToolCall, ToolVerdict } from "./providers/types.ts";
import { lookTool } from "./preview/look.ts";
import { usePageTool } from "./preview/usePage.ts";
import { connectionsTool, getRepoTool, offerRepoTool } from "./rules/mapTool.ts";
import { mergeOrder } from "./rules/repoMap.ts";
import { HelperDesk } from "./runs/helpers.ts";
import { RunManager } from "./runs/RunManager.ts";
import { startServer } from "./server.ts";
import { findRules } from "./settings/findRules.ts";
import type { ToolPayload } from "./chats/types.ts";
import { createTeam } from "./team.ts";
import { ASK, USER_SERVER } from "./tools/askUser.ts";
import { chatTools } from "./tools/chatTools.ts";
import type { OwnTool } from "./tools/ownServer.ts";
import { JIRA_SERVER, jiraToolList } from "./jira/tools.ts";
import { NOTES_SERVER, noteTools } from "./automations/tool.ts";
import { onlyLooks, Programs, realMac } from "./computer/programs.ts";
import { realWindows, WindowsPrograms } from "./computer/programsWindows.ts";
import { Use } from "./computer/use.ts";
import { programsNow } from "./programs/programs.ts";
import { agentsNow } from "./providers/claude/spawn.ts";
import { OtherCode } from "./workspace/otherCode.ts";
import { pythonFirst } from "./workspace/pythons.ts";
import { createWork } from "./workspace/work.ts";
import { branchIn } from "./workflows/code.ts";
import { workflowsTool } from "./workflows/tool.ts";
import { Workflows } from "./workflows/workflows.ts";
import { ServerAgents } from "./servers/agents.ts";
import { Servers } from "./servers/servers.ts";
import { Ssh } from "./servers/ssh.ts";
import { serversTool } from "./servers/tool.ts";
import { WITHOUT_REPO } from "../../shared/withoutRepo.ts";
import { MapNudge } from "./codemap/nudge.ts";
import { codeMapTool } from "./codemap/tool.ts";
import { problemsTool } from "./language/tool.ts";
import { memoryTool, REVISIT } from "./memory/tool.ts";

/** Turn a start-up failure into one line the user can act on. */
function startupMessage(err: unknown, port: number | undefined): string | null {
  if (err instanceof AppError) return err.message;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === "EADDRINUSE") {
    return `Port ${port} is already in use. Close the other Z7 Code, or set Z7_PORT to another number.`;
  }
  if (code === "EACCES" && port !== undefined) {
    return `Port ${port} can't be used by this user. Set Z7_PORT to a number above 1024.`;
  }
  return null;
}

let port: number | undefined;
try {
  const config = readConfig();
  port = config.port;
  mkdirSync(config.dataDir, { recursive: true });
  onlyOne(config.dataDir);
  clockIs(twelveHours());
  lockAround(config.dataDir, config.port, config.devicesPort);
  const db = openWithBackups(config.dataDir);
  const bus = createChatBus();
  const store = new ChatStore(db, bus);
  const stream = new StreamBuffer(store, bus);
  const secrets = new Keychain(config.keychainPath, join(config.dataDir, SIGN_IN_KEY), process.platform === "darwin" || config.keychainPath !== undefined ? null : join(config.dataDir, SAVED_SIGN_INS));
  const team = createTeam({ db, store, dataDir: config.dataDir, secrets, slackBase: config.slackBase, googleBase: config.googleBase, googleClient: ownClient(config.googleClient), ask: (question) => computer.during(() => askClaude({ ...question, env: usual(), usage: (info) => stops.heard(info), reached, ...(config.claudePath === undefined ? {} : { executable: config.claudePath }) })) });
  // Without them agents work without the team's skills and rules, and nobody would notice.
  team.settings.lookForTeamRepo(({ workingFolder }) => findRules({ workingFolder, repos: store.listProjects().map((p) => p.rootPath) }));
  const accounts: Accounts = new Accounts({
    dataDir: config.dataDir,
    keyFile: join(config.dataDir, SIGN_IN_KEY),
    settings: team.settings,
    store,
    changes: team.changes,
    security: config.keychainPath,
    status: async (env) => {
      const now = await claudeStatus(config.claudePath, env);
      return { signedIn: now.state === "ok", who: now.state === "ok" ? now.name : null };
    },
  });
  accounts.isAtWork = (provider, id) => (db.prepare("SELECT id, model FROM threads WHERE run_state IN ('running', 'waiting') AND deleted_at IS NULL").all() as { id: string; model: string }[]).some((t) => providerOf(t.model) === provider && accounts.at(t.id, provider) === id);
  accounts.used = (id) => stops.known(id);
  accounts.tryOut = (id) => stops.ask(id);
  accounts.onMove = (threadIds) => stops.moved(threadIds);
  accounts.endSignIn = (provider, id) => work.terminals.closeOf(setUpKey(provider, id));
  /** What Claude Code is started with outside of the chats: the usual account. */
  const usual = () => claudeAs(process.env, accounts.vars("claude", accounts.of(null)));
  const apiModels = new ApiConnections(db, secrets);
  const others = new OtherPrograms({ dataDir: config.dataDir, api: apiModels, accounts: { of: (threadId, id) => accounts.of(threadId, id), began: (threadId, id, account) => accounts.began(threadId, id, account), ready: (id, account, closed) => accounts.ready(id, account, closed), vars: (id, account) => accounts.vars(id, account), folder: (id, account) => accounts.folder(id, account), usual: (id) => accounts.usualFolder(id) }, isOn: (id) => team.settings.get().otherPrograms.includes(id), check: (opts, call) => check(opts, call), tools: (opts) => toolsForOthers(opts) });
  const work = createWork({ db, others, accounts, apiModels, store, team, dataDir: config.dataDir, ghPath: config.ghPath, claudePath: config.claudePath, trashPath: config.trashPath, ...(config.gitBase === undefined ? {} : { gitBase: (host: string) => `${config.gitBase}/${host}` }) });
  /** A command finds its packages, and an install does not go into the user's own ones. */
  const withPackages = async (verdict: ToolVerdict, { cwd, threadId }: SessionOptions, { tool, input, cwd: at }: ToolCall): Promise<ToolVerdict> => {
    const full = verdict.decision !== "block" && tool === "Bash" && takesRoom(String(input.command ?? "")) ? await computer.noRoom("nothing is installed or cloned") : null;
    if (full !== null) return { decision: "block", reason: `${full} Tell the user; don't delete anything to make room.` };
    if (verdict.decision !== "block" && tool === "Bash" && work.branches.copyAt(cwd)) await work.packages.before(cwd, String(input.command ?? ""));
    const ask = verdict.decision !== "block" && tool === "Bash" ? pythonFirst(work.pythons, store, { threadId, root: cwd, cwd: at, command: String(input.command ?? "") }) : null;
    if (ask !== null) return { decision: "block", reason: ask };
    return verdict;
  };
  const otherCode = new OtherCode({ store, elsewhere: work.elsewhere, map: team.repoMap, folderOf: team.folderOf, bring: (github, step) => work.getRepo(github, step) });
  const computer: Computer = new Computer({
    db,
    settings: team.settings,
    changes: team.changes,
    senses: config.computerFile === undefined ? realSenses : sensesFrom(config.computerFile),
    startHolder: config.computerFile !== undefined ? pretend : process.platform === "darwin" ? caffeinate : process.platform === "win32" ? stayAwakeWindows : null,
    lid: config.computerFile !== undefined ? pretendLid() : process.platform === "darwin" ? realLid : process.platform === "win32" ? windowsLid(config.dataDir) : null,
    env: process.env,
    folders: () => [config.dataDir, team.settings.get().copiesFolder],
    stops: () => stops,
    runs: () => runs,
    onBack: () => {
      automations.engine.lookSoon();
      void work.github.refresh();
    },
  });
  const reached = (yes: boolean) => (yes ? computer.network.worked() : computer.network.failed(true));
  const offline = () => computer.isOffline();
  work.github.offline = offline;
  team.newest.offline = offline;
  work.clones.noRoom = () => computer.noRoom("the repo was not fetched");
  const stops: Stops = new Stops({ outside: () => computer.outside(), db, store, settings: team.settings, limits: team.guard.limits, changes: team.changes, accountOf: (threadId) => (threadId !== null && runs.isAnswering(threadId) ? accounts.at(threadId) : accounts.of(threadId)), atWork: () => (db.prepare("SELECT id, model FROM threads WHERE run_state IN ('running', 'waiting') AND deleted_at IS NULL").all() as { id: string; model: string }[]).filter((t) => providerOf(t.model) === "claude").map((t) => accounts.at(t.id)), read: async (account) => {
    const reading = await askUsage({ executable: config.claudePath, env: claudeAs(process.env, accounts.vars("claude", account)) });
    // No plan can also mean that Claude just refused the sign-in.
    if (!reading.plan) await accounts.look("claude", account);
    return reading;
  }, runs: () => runs });
  team.jobs.gate = stops;
  const kubeconfig = join(config.dataDir, "kube", "config");
  const servers = new Servers({ db, secrets, changes: team.changes, ssh: new Ssh({ dataDir: config.dataDir, program: config.sshPath }), kube: new Kube({ program: config.kubectlPath, more: kubeconfig }), kubeconfig, aws: config.awsPath, docker: config.dockerBin, terminals: work.terminals, downloads: config.downloadsPath ?? join(homedir(), "Downloads"), ...(config.lan && { lan: { addresses: () => config.lan!.split(",") } }) });
  const workflows = new Workflows({ db, store, changes: team.changes, dataDir: config.dataDir, docker: servers.docker, codeLinks: () => team.settings.get().codeLinks });
  team.has.workflows = (projectId) => workflows.has(projectId);
  const serverAgents = new ServerAgents(servers, () => team.guard.free);
  team.has.servers = () => servers.docker.here || servers.list().length > 0 || servers.access.all().size > 0;
  const checklist: Checklist = new Checklist({ db, store, changes: team.changes, runs: () => runs, planOf: (threadId) => work.plans.newest(threadId)?.steps ?? [] });
  const saidOnce = new Set<string>();
  const nudge = new MapNudge();
  /** Before every tool call of every chat, whichever program makes it. */
  const check = async (from: SessionOptions, made: ToolCall): Promise<ToolVerdict> => {
    const { opts, call } = asStartedBy(from, providerOf(from.model.model) === "claude" ? made : { ...made, readsUnseen: true });
    const verdict = await checked(opts, call);
    // Another program has no place for a word beside a step, so it gets it in place of the step, once.
    if (verdict.decision === "allow" && !call.readsUnseen && !opts.skills?.noRepo && team.codeMap.isOn()) {
      const said = nudge.note(opts.threadId, opts.cwd, call);
      if (said !== null) return { ...verdict, note: [verdict.note, said].filter(Boolean).join("\n\n") };
    }
    if (verdict.note === undefined || verdict.decision === "block" || !call.readsUnseen) return verdict;
    const said = `${opts.threadId}\n${call.helperId ?? ""}\n${verdict.note}`;
    if (saidOnce.has(said)) return verdict;
    saidOnce.add(said);
    return { decision: "block", reason: `${verdict.note}\n\nThis step was not done, so that you read this first. Do it again if it still fits.` };
  };
  const checked = async (opts: SessionOptions, given: ToolCall): Promise<ToolVerdict> => {
    const stopping = await runs.before(opts.threadId, given.callId);
    if (stopping) return stopping;
    if (given.tool === START_PROGRAM && (opts.interactionMode === "plan" || given.helper !== null)) return { decision: "block", reason: "Only the chat's own agent starts programs, and not while the chat only looks." };
    if (given.tool === APP_DO && given.helper !== null) return { decision: "block", reason: "Only the chat's own agent asks the user for this. Tell it in your answer what you found." };
    const call = asCommand(given, opts.cwd);
    const refused = await serverAgents.check(opts.threadId, call, opts.interactionMode === "plan" && (looksOnly(opts.skills?.mode ?? null) || opts.skills?.noRepo !== true));
    if (refused !== null) return { decision: "block", reason: refused };
    return withAuto(both(auto.check(opts.threadId, call), () => checklist.check(opts.threadId, call)), () => otherCode.check(opts.threadId, opts.skills?.agent ?? null, call, async () => withPackages(await team.check(opts, call), opts, call)));
  };
  const workflowsFor = (threadId: string, without: boolean) => {
    const chat = without ? null : store.getThread(threadId);
    if (!chat || !workflows.has(chat.projectId)) return [];
    return [workflowsTool(workflows, { projectId: chat.projectId, branch: () => branchIn(store.getThread(threadId)?.worktreePath ?? store.getProject(chat.projectId)?.rootPath ?? "") })];
  };
  const remembers = (threadId: string) => memoryTool({ memory: team.memory, store, decided: (id, words) => ({ here: work.agreed.about(id, words), elsewhere: work.chatNotes.others(id, words) }) }, threadId);
  const mapOf = (threadId: string) => {
    if (!team.codeMap.isOn()) return [];
    const placeOf = (id: string) => {
      const t = store.getThread(id);
      const p = t && t.projectId !== WITHOUT_REPO ? store.getProject(t.projectId) : null;
      return p ? { title: p.title, folder: t!.worktreePath ?? p.rootPath, branch: t!.branch } : null;
    };
    const repos = () => store.listProjects().filter((p) => p.id !== WITHOUT_REPO).map((p) => ({ title: p.title, folder: p.rootPath }));
    return [codeMapTool({ map: team.codeMap, here: () => placeOf(threadId), beside: () => store.partsOf(threadId).flatMap((id) => placeOf(id) ?? []), others: repos, linked: (folder) => team.codeFolders.linked(threadId, folder), mayRead: (path) => team.guard.check(threadId, { tool: "Read", input: { file_path: path }, cwd: dirname(path), helper: null }, null, { again: true }).decision === "allow" })];
  };
  const problemsOf = (threadId: string) => {
    const folders = () => [threadId, ...store.partsOf(threadId)].flatMap((id) => {
      const t = store.getThread(id);
      return t && t.projectId !== WITHOUT_REPO ? (t.worktreePath ?? store.getProject(t.projectId)?.rootPath ?? []) : [];
    });
    return folders().length === 0 ? [] : [problemsTool({ languages: work.languages, folders })];
  };
  /**
   * The app's own tools of a chat, the same for every program. `claude` = Claude Code runs it: only there `agents` looks at the
   * helpers of its own Agent tool, and start_agents is only for those that start elsewhere. Another program starts all of its
   * helpers with start_agents.
   */
  const ownToolsOf = (threadId: string, skills: SessionSkills | undefined, claude: boolean): readonly OwnTool[] => {
    const plan = store.getThread(threadId)?.interactionMode === "plan";
    const commands = skills?.agent?.uses.includes("commands") ?? true;
    return forStarted(skills, [
      ...work.agreed.tools(threadId), work.chatNotes.tool(threadId), remembers(threadId), ...mapOf(threadId), ...problemsOf(threadId),
      ...(claude && skills?.agent?.helpers.length ? [helpers.tool(threadId)] : []),
      ...((claude ? team.startsElsewhere(skills) : !skills?.started) ? [agents.tool(threadId, skills, claude)].filter((t) => t !== null) : []),
      ...appTools(doing, threadId, skills?.alone === true),
      ...(skills?.alone ? [] : [laterTool(laters, threadId), ...(!skills?.noRepo && commands && !plan ? programTools(running, threadId, skills?.closed?.rules ?? []) : [])]),
      ...(skills?.mode === "auto" && auto.mayLead(threadId) ? [auto.tool(threadId), auto.stepsTool(threadId), ...(skills.alone ? [] : [directTool((sends) => auto.direct(threadId, sends))])] : []),
      ...(skills?.mode && !skills.alone ? [switches.tool(threadId)] : []),
      ...(!skills?.noRepo && (skills?.mode === "debug" || skills?.mode === "auto") ? [lookTool(work.previews, threadId), ...(plan ? [] : [usePageTool(work.previews, threadId)])] : []),
      planLimitsOf(threadId),
      ...workflowsFor(threadId, skills?.noRepo === true || !commands),
      ...(skills?.agent?.servers === true || commands ? [serversTool(serverAgents, threadId)] : []),
      ...(skills?.worksIn ? [work.folders.tool(threadId)] : []),
      ...(skills?.map ? [connectionsTool(team.repoMap, team.folderOf, { elsewhere: work.elsewhere, threadId, named: (repos) => otherCode.named(threadId, repos) }, !claude && !skills.worksIn)] : []),
      ...(skills?.noRepo ? [offerRepoTool((repo) => work.elsewhere.find(repo))] : []),
      ...(skills?.fetches ? [getRepoTool((repo) => work.elsewhere.find(repo), (github) => otherCode.bring(threadId, github), (repo, files) => otherCode.files(threadId, repo, () => work.elsewhere.someFiles(repo, threadId, files)), (repo) => work.elsewhere.stateOf(repo.root!, repo.github))] : []),
    ]);
  };
  /** Other programs than Claude: the same tools, behind one server of the app (`providers/others/ownTools.ts`). */
  const toolsForOthers = ({ threadId, skills }: SessionOptions): Given[] => [
    ...givenFrom(USER_SERVER, [ASK, ...(skills?.started ? [] : chatTools(skills?.mode ?? null, skills?.alone, (way, send) => auto.took(threadId, way, send), skills?.noRepo === true && !skills.opens)), ...ownToolsOf(threadId, skills, false)]),
    ...givenFrom(ARTIFACTS_SERVER, artifactTools({ artifacts: team.artifacts, readFile: (id, path) => repoFile(work.files, id, path) }, threadId)),
    ...(skills?.jira ? givenFrom(JIRA_SERVER, jiraToolList(team.jira, (key) => team.tickets.look(threadId, key))) : []),
    ...(skills?.notes ? givenFrom(NOTES_SERVER, noteTools(team, threadId)) : []),
  ];
  const contexts: ChatContexts = new ChatContexts(store, (threadId) => runs.contextOf(threadId), () => team.settings.get().shortenAt);
  const prompts = new SentPrompts(db);
  let agents: WithAgents;
  const names = new ChatNames(store, (question) => askClaude({ ...question, env: usual(), usage: (info) => stops.heard(info), reached, spent: (dollars) => team.guard.limits.spent("chat title", dollars), ...(config.claudePath === undefined ? {} : { executable: config.claudePath }) }));
  const otherLimits = new OtherLimits((id, account) => others.usage(id, account), team.changes);
  /** How much of each program's plan is used, as far as it is known; asked for beside when it is old. */
  const rooms = (): Rooms => {
    const all: Rooms = {};
    const claude = roomOf(stops.windows(accounts.of(null)).windows);
    if (claude) all.claude = claude;
    for (const id of team.settings.get().otherPrograms) {
      if (id === "claude") continue;
      const room = roomOf(otherLimits.of(id, accounts.of(null, id)).windows);
      if (room) all[id] = room;
    }
    return all;
  };
  /** The same numbers as the Limits page and the limit line of the chat, of the chat's own accounts. */
  const planLimitsOf = (threadId: string) => planLimitsTool({
    programs: () => ["claude", ...team.settings.get().otherPrograms.filter((id) => id !== "claude")],
    of: async (id, fresh) => {
      if (id === "claude") {
        const account = stops.accountOf(threadId);
        if (fresh) await stops.ask(account);
        return stops.windows(account);
      }
      const account = accounts.of(threadId, id);
      return fresh ? otherLimits.fresh(id, account) : otherLimits.of(id, account);
    },
    models: () => work.agentPrograms.usable(),
  });
  const limitSwitch = new LimitSwitch({ settings: team.settings, model: (threadId) => store.getThread(threadId)?.model ?? null, models: work.agentPrograms, rooms, setModel: (threadId, model) => work.chats.setModel(threadId, model, null) });
  const runs: RunManager = new RunManager({ atLimit: (threadId) => limitSwitch.atLimit(threadId), wrote: (threadId) => void names.look(threadId), answered: (threadId) => void contexts.keep(threadId).catch((err: unknown) => console.error(`could not keep how much of chat ${threadId} is in view`, err)), tooLong: (threadId) => contexts.isTooLong(threadId), limits: stops, db, store, stream, atOnce: () => computer.atOnce(team.settings.get().agentsAtOnce), unreachable: () => computer.network.lost(), skillsFor: (thread) => team.skillsFor(thread), pageOf: (thread, path) => team.pageTitle(thread.projectId, path), decided: (threadId, text) => work.agreed.note(threadId, text), remembered: (threadId, text) => team.memory.note(threadId, text), skillsNamed: (threadId, text, open) => team.skillsNamed(threadId, text, open), rulesGiven: (callId) => team.rulesGiven(callId), folderFor: async (thread, text, signal) => {
    await noNewCopy(thread, computer);
    const where = await work.chats.folderFor(thread, text, signal);
    for (const t of [store.getThread(thread.id), ...store.partsOf(thread.id).map((id) => store.getThread(id))]) if (t && t.projectId !== WITHOUT_REPO) team.codeMap.soon(t.worktreePath ?? store.getProject(t.projectId)?.rootPath ?? "");
    return where;
  }, filesFor: (files) => work.attachments.forClaude(files), keepPicture: (threadId, name, bytes) => work.attachments.addSeen(name, bytes, threadId), asks: work.asks, snapshots: work.snapshots, plans: work.plans, checklist, autoNote: (run, plan) => [auto.note(run, plan), laters.note(run), doing.note(run), helpers.earlier(run.threadId, providerOf(run.model) === "claude")].filter(Boolean).join("\n\n") || null, catchUp: (threadId) => work.sessions.beforeMessage(threadId), flagged: { drops: () => team.settings.get().dropFlagged, cut: (sessionId, turnIds) => cutBefore(sessionId, turnIds), dropFiles: (ids, threadId) => work.attachments.drop(ids, threadId) }, isOpenElsewhere: async (threadId) => (await work.sessions.openIn(threadId)) !== null, provider: agents = new WithAgents(new ProviderRouter(new ClaudeProvider({ sent: (opts, prompt) => prompts.sent(opts, prompt), dataDir: config.dataDir, foldersOf: (threadId) => store.allFoldersOf(threadId), usage: (info, account) => (accounts.keepSoon("claude", account), stops.heard(info, account)), accounts: { of: (threadId) => accounts.of(threadId), vars: (id) => accounts.vars("claude", id), ready: (id) => accounts.ready("claude", id), began: (threadId, id) => accounts.began(threadId, "claude", id) }, reached, env: { ...process.env, CLAUDE_ENV_FILE: work.pythons.envFile() }, ...(config.claudePath === undefined ? {} : { executable: config.claudePath }), check, open: () => [team.settings.get().copiesFolder], helpersAtOnce: () => team.settings.get().helpersAtOnce, helperBack: (threadId, callId) => helpers.back(threadId, callId), helperOf: (threadId, agentId) => helpers.of(threadId, agentId), pluginHook: (opts, plugin, at, event) => team.plugins.hook(plugin, at, event, { folder: opts.cwd, closed: opts.skills?.closed }, opts.threadId), ending: (threadId, text, working) => (working ? helpers.ending(threadId, true) : [otherCode.ending(threadId, text) ?? helpers.ending(threadId) ?? checklist.ending(threadId), team.settings.get().noQuestions ? asksAtEnd(text, store.getThread(threadId)?.mode ?? null) : null, team.skillsUnread(threadId)].filter(Boolean).join("\n\n") || null), reminder: (threadId, why, helper) => {
    if (why === "shortened") team.shortened(threadId);
    return [why === "helper" ? otherCode.told(threadId, helper) : null, work.chatNotes.reminder(threadId, why), why === "helper" ? team.memory.forHelper(threadId) : [team.memory.shortened(threadId), REVISIT].filter(Boolean).join("\n\n"), why === "shortened" ? checklist.shortened(threadId) : null, why === "shortened" ? helpers.shortened(threadId) : null].filter(Boolean).join("\n\n") || null;
  }, tools: createToolbox(team.tools, team, team, { artifacts: team.artifacts, readFile: (threadId, path) => repoFile(work.files, threadId, path) }, (threadId, skills) => ownToolsOf(threadId, skills, true), (threadId, way, send) => auto.took(threadId, way, send), (threadId) => (callId, question, waits) => helpers.ask(threadId, callId, question, waits), { of: (opts, plugin) => scriptServer(team.plugins, plugin, { folder: opts.cwd, closed: opts.skills?.closed }, opts.threadId), stop: (threadId) => team.plugins.stop(threadId) }) }), others), { check, skillsOf: (threadId, name, model) => team.skillsOfHelper(store.getThread(threadId)!, name, model), models: work.agentPrograms, rooms, earlier: (threadId, agentId) => helpers.conversation(threadId, agentId), back: (threadId, callId) => helpers.back(threadId, callId) }) });
  work.connect(runs);
  bus.on("event", (e) => {
    if (e.type !== "item.upserted" || (e.payload.status !== "completed" && e.payload.status !== "failed")) return;
    const command = (e.payload.payload as Partial<ToolPayload> | null)?.input?.command;
    if (typeof command === "string" && /\bworktree\s+(add|remove|move|prune)\b/.test(command)) void work.folders.followWorktrees(e.threadId, e.payload.createdAt).catch((err: unknown) => console.error("a worktree an agent made could not be put on the list", err));
  });
  work.copies.goesOn = (threadId) => auto.isOn(threadId) || automations.store.isAtWork(threadId) || running.isBusy(threadId) || laters.list(threadId).length > 0;
  team.guard.asksFirst = (threadId, call) => work.folders.asksFirst(threadId, call) ?? serverAgents.asksFirst(threadId, call) ?? helpers.asksFirst(threadId, call);
  const automations = createAutomations({ db, chats: store, bus, team, work, runs, stopped: () => stops.hold() !== null, offline: { is: offline, failed: () => computer.network.failed(false) }, held: (repo, branch) => auto.holds(repo, branch) });
  const helpers = new HelperDesk({ db, store, bus, changes: team.changes, rulesOf: (projectId) => team.rules.count(projectId), orderOf: (from, repo) => mergeOrder(team.repoMap.of(from), repo), runs: () => runs, quiet: () => team.settings.get().noQuestions && !team.guard.free.all, alone: () => team.settings.get().noQuestions });
  const switches = new Switches({ db, store, bus, changes: team.changes, agents: team.agents, chats: () => work.chats, runs: () => runs, quiet: () => team.settings.get().noQuestions });
  const auto: Auto = new Auto({ db, store, bus, helpers, switches, checklist, changes: team.changes, decisions: team.decisions, branches: work.branches, snapshots: work.snapshots, placeOf: team.placeOf, runs: () => runs, pull: () => automations.pull, taken: (repo, number) => automations.store.runs({ subject: pullKey({ ...repo, number }), states: ["waiting", "working"] }).length > 0, later: { waits: (id) => running.waits(id), lost: (id, since) => running.lost(id, since) } });
  work.chats.onStop = (threadId, stop) => auto.stopFor(threadId, stop);
  const laters = new Laters({ db, store, bus, changes: team.changes, runs: () => runs, limits: team.guard.limits });
  const doing = new Doing({ free: () => team.guard.free.all, quiet: (threadId) => team.settings.get().noQuestions && !auto.isDirect(threadId), db, store, decisions: team.decisions, changes: team.changes, runs: () => runs });
  const running = new Running({ db, store, bus, changes: team.changes, programs: work.programs, pythons: work.pythons, packages: work.packages, isCopy: (path) => work.branches.copyAt(path) !== null, guard: team.guard, laters, dataDir: config.dataDir });
  work.onLeave = (path) => running.leaveFolder(path);
  const databases = new Databases({ db, secrets, changes: team.changes, jobs: team.jobs, kube: new Kube({ program: config.kubectlPath }), find: {
    ...(config.aroundFile === undefined ? {} : { around: aroundFrom(config.aroundFile) }),
    folders: () => [...store.listProjects().map((p) => p.rootPath), ...(team.settings.get().workingFolder === null ? [] : [team.settings.get().workingFolder!])],
    leaveOut: () => [config.dataDir, team.settings.get().copiesFolder],
  } });
  const devices = new Devices({ db, changes: team.changes, dataDir: config.dataDir, port: config.devicesPort, helper: config.helperPath ?? HELPER });
  const backups = new Backups({ db, dataDir: config.dataDir, changes: team.changes });
  const version = new Version({ now: versionHere(), runs: inApp ? "app" : "folder", changes: team.changes, github: work.github, offline, from: config.releasesUrl });
  const extensions = new Extensions({ folder: join(config.dataDir, "extensions"), from: config.extensionsUrl, changes: team.changes });
  const frame = await startFrameServer();
  const use = new Use({
    dataDir: config.dataDir,
    copiesFolder: () => team.settings.get().copiesFolder,
    copies: () => work.copies.room(),
    titleOf: (threadId) => store.getThread(threadId)?.title ?? null,
    ours: () => ({ agents: agentsNow(), programs: programsNow(), terminals: work.terminals.pids() }),
  });
  const server = await startServer({ db, backups, version, extensions, workflows, servers, bus, store, stream, runs, contexts, otherLimits, limitSwitch, team, work, automations, auto, switches, checklist, helpers, stops, computer, use, ...(process.platform === "darwin" ? { programs: new Programs(config.computerFile === undefined ? realMac : onlyLooks) } : process.platform === "win32" && config.computerFile === undefined ? { programs: new WindowsPrograms(realWindows()) } : {}), laters, running, databases, devices, doing, frame }, { port: config.port, dataDir: config.dataDir, pageDir: config.pageDir });
  // Only now: when the port was free, no other Z7 Code is working on these chats.
  team.recover();
  work.snapshots.sweep();
  await computer.start();
  runs.recover();
  stops.start();
  accounts.start();
  computer.follow();
  team.changes.listen((what) => {
    if (what === "settings") runs.startWaiting();
  });
  work.start();
  automations.start();
  helpers.start();
  // Before Auto, which would ask the agent how it goes on.
  switches.start();
  auto.start();
  laters.start();
  doing.start();
  running.start();
  team.newest.start();
  team.codeMap.start();
  backups.start();
  version.start();
  workflows.start();
  servers.start();
  void devices.start();
  quitOnSignals(async () => {
    await devices.stop();
    await server.close();
    await frame.close();
    await databases.close();
    await servers.close();
    automations.stop();
    auto.stop();
    helpers.close();
    laters.stop();
    doing.stop();
    team.codeMap.stop();
    accounts.stop();
    stops.stop();
    computer.stop();
    running.stop();
    backups.stop();
    version.stop();
    await workflows.stop();
    await work.stop();
    team.close();
    await runs.shutdown();
    await Promise.all([endAll(), endAway()]);
    db.close();
  });
  answerDesktop({ atWork: () => (db.prepare("SELECT count(*) AS n FROM threads WHERE run_state IN ('running', 'waiting') AND deleted_at IS NULL").get() as { n: number }).n });
  await tellDesktop({ ready: server.port });
  console.log(`Z7 Code backend on http://127.0.0.1:${server.port} (data: ${config.dataDir})`);
} catch (err) {
  const plain = startupMessage(err, port);
  if (plain) {
    console.error(plain);
  } else {
    console.error("Z7 Code could not start. The details below are for a bug report.");
    console.error(err);
  }
  const inUse = (err as NodeJS.ErrnoException | null)?.code === "EADDRINUSE";
  await tellDesktop({ problem: inUse ? `Another program already uses port ${port}, most likely Z7 Code in a terminal. Stop it there with Ctrl-C, then open the app again.` : (plain ?? "Something unexpected went wrong. Open the app again. If it happens again, restart the computer.") });
  process.exit(1);
}
