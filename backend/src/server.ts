import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import type { FrameServer } from "./artifacts/frame.ts";
import { registerArtifactMethods, registerArtifactRoutes } from "./artifacts/methods.ts";
import { registerAttachmentRoutes } from "./chats/attachments.ts";
import type { ChatBus } from "./chats/bus.ts";
import { type ChatContexts, registerThreadContext } from "./chats/context.ts";
import { registerRawContext } from "./chats/raw.ts";
import { registerThreadHas } from "./chats/has.ts";
import type { Backups } from "./db/backups.ts";
import { registerBackupMethods } from "./db/methods.ts";
import { type Extensions, registerExtensionMethods, registerExtensionRoute } from "./extensions/extensions.ts";
import type { Version } from "./version/version.ts";
import { registerChatMethods } from "./chats/methods.ts";
import type { ChatStore } from "./chats/store.ts";
import type { StreamBuffer } from "./chats/streamBuffer.ts";
import type { Computer } from "./computer/computer.ts";
import { registerComputerMethods } from "./computer/methods.ts";
import type { Controls } from "./computer/programs.ts";
import type { Use } from "./computer/use.ts";
import type { Laters } from "./later/laters.ts";
import type { Running } from "./later/running.ts";
import { registerLaterMethods } from "./later/methods.ts";
import { registerLimitMethods } from "./limits/methods.ts";
import type { LimitSwitch } from "./limits/switch.ts";
import type { OtherLimits } from "./limits/others.ts";
import type { Stops } from "./limits/stops.ts";
import { registerRunMethods } from "./runs/methods.ts";
import type { RunManager } from "./runs/RunManager.ts";
import { registerHelperMethods } from "./runs/helperMethods.ts";
import type { HelperDesk } from "./runs/helpers.ts";
import { registerContextMethods, registerGoogleRoute } from "./context/methods.ts";
import type { Auto } from "./auto/auto.ts";
import type { Doing } from "./doing/doing.ts";
import type { Switches } from "./auto/switches.ts";
import { registerAutoMethods, registerSwitchMethods } from "./auto/methods.ts";
import { deviceOf } from "./link/fromDevice.ts";
import type { Devices } from "./link/devices.ts";
import { registerDeviceMethods } from "./link/methods.ts";
import type { Databases } from "./database/databases.ts";
import { registerDatabaseMethods } from "./database/methods.ts";
import type { Checklist } from "./checklist/checklist.ts";
import { registerChecklistMethods } from "./checklist/methods.ts";
import type { Automations } from "./automations/automations.ts";
import { registerTeamMethods, type Team } from "./team.ts";
import { registerPage } from "./page.ts";
import { registerEditingRoutes } from "./workspace/fromComputer.ts";
import { registerFileRoutes } from "./workspace/files.ts";
import { registerAccountMethods } from "./accounts/methods.ts";
import { registerLanguageMethods } from "./language/methods.ts";
import { registerWorkflowMethods, registerWorkflowRoutes } from "./workflows/methods.ts";
import type { Workflows } from "./workflows/workflows.ts";
import { registerServerMethods, registerServerRoutes } from "./servers/methods.ts";
import type { Servers } from "./servers/servers.ts";
import { registerWorkMethods } from "./workspace/methods.ts";
import type { Work } from "./workspace/work.ts";
import { MethodRegistry, registerDebugMethods } from "./ws/methods.ts";
import { originGuard } from "./ws/origin.ts";
import { registerWsRoute } from "./ws/route.ts";
import { openShellSub } from "./ws/shellSubscription.ts";
import { registerTerminalRoute } from "./ws/terminal.ts";
import type { Topics } from "./ws/subscription.ts";
import { openThreadSub } from "./ws/threadSubscription.ts";

export interface ServerDeps {
  db: DatabaseSync;
  bus: ChatBus;
  store: ChatStore;
  stream: StreamBuffer;
  runs: RunManager;
  team: Team;
  work: Work;
  /** Not there in tests that do without them. */
  automations?: Automations;
  auto?: Auto;
  switches?: Switches;
  checklist?: Checklist;
  helpers?: HelperDesk;
  laters?: Laters;
  stops?: Stops;
  contexts?: ChatContexts;
  otherLimits?: OtherLimits;
  limitSwitch?: LimitSwitch;
  computer?: Computer;
  use?: Use;
  /** Left out = not a Mac. */
  programs?: Controls;
  running?: Running;
  databases?: Databases;
  /** What Claude asks the app to do for the user. */
  doing?: Doing;
  /** Copies of the file with the chats. */
  backups?: Backups;
  /** Is there a newer Z7 Code? */
  version?: Version;
  extensions?: Extensions;
  /** `.github/workflows`, run here. */
  workflows?: Workflows;
  /** Servers over ssh, and Kubernetes clusters. */
  servers?: Servers;
  /** The phone and other devices of the user. */
  devices?: Devices;
  /** Where artifacts are shown from. */
  frame?: FrameServer;
}

export interface ServerOptions {
  port: number; // 0 = any free port (tests)
  hostname?: string;
  dataDir?: string;
  /** The built page, where the server shows it itself. */
  pageDir?: string | undefined;
  /** Idle time before the server sends `hb` (default 20 s). */
  heartbeatMs?: number;
}

export interface RunningServer {
  port: number;
  bootId: string;
  close(): Promise<void>;
}

export function startServer(deps: ServerDeps, opts: ServerOptions): Promise<RunningServer> {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });
  // Files are sent another way; the largest message is a text the editor saves.
  wss.options.maxPayload = 32 * 1024 * 1024;
  // A long chat is some MB of text, which a phone away from home waits long for. Each message by itself, so nothing is kept in memory per page.
  wss.options.perMessageDeflate = { threshold: 32 * 1024, serverNoContextTakeover: true, clientNoContextTakeover: true, zlibDeflateOptions: { level: 1 } };
  const bootId = randomUUID();
  let port = opts.port;

  app.use("/api/*", originGuard(() => port));
  app.get("/api/health", (c) => {
    const row = deps.db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get() as { value: string } | undefined;
    return c.json({ ok: true, dataDir: opts.dataDir ?? null, createdAt: row?.value ?? null });
  });
  registerAttachmentRoutes(app, deps.work.attachments, deps.store);
  registerFileRoutes(app, deps.work.files);
  if (deps.extensions) registerExtensionRoute(app, deps.extensions);
  registerEditingRoutes(app, deps.work.editing);
  if (deps.workflows) registerWorkflowRoutes(app, deps.workflows);
  if (deps.servers) registerServerRoutes(app, deps.servers);
  registerGoogleRoute(app, deps.team.google);
  registerArtifactRoutes(app, deps.team.artifacts);
  const methods = new MethodRegistry();
  registerDebugMethods(methods);
  registerRunMethods(methods, deps.runs, deps.work, deps.team.tickets, deps.laters);
  registerChatMethods(methods, deps.store);
  if (deps.contexts) registerThreadContext(methods, deps.contexts);
  registerRawContext(methods, deps.store, (threadId) => {
    const thread = deps.store.getThread(threadId);
    return thread ? deps.team.skillsFor(thread).instructions : "";
  });
  registerTeamMethods(methods, deps.team);
  registerWorkMethods(methods, deps.work, deps);
  registerLanguageMethods(methods, deps.work.languages);
  if (deps.work.accounts) registerAccountMethods(methods, deps.work.accounts, { store: deps.store, usedNow: (id) => void deps.stops?.windows(id), moved: (id) => deps.work.agentPrograms.moved(id) });
  registerContextMethods(methods, { contexts: deps.work.contexts, slack: deps.team.slack, google: deps.team.google, port: () => port });
  registerArtifactMethods(methods, { artifacts: deps.team.artifacts, chats: deps.store, runs: deps.runs, work: deps.work, framePort: () => deps.frame?.port ?? null });
  deps.automations?.register(methods);
  if (deps.auto) registerAutoMethods(methods, deps.auto);
  if (deps.switches) registerSwitchMethods(methods, deps.switches);
  if (deps.checklist) registerChecklistMethods(methods, deps.checklist);
  registerThreadHas(methods, { store: deps.store, plans: deps.work.plans, agreed: deps.work.agreed, memory: deps.team.memory, artifacts: deps.team.artifacts, tickets: deps.team.tickets, checklist: deps.checklist });
  if (deps.helpers) registerHelperMethods(methods, deps.helpers);
  if (deps.laters && deps.running) registerLaterMethods(methods, deps.laters, deps.running, deps.work);
  if (deps.stops) registerLimitMethods(methods, { db: deps.db, limits: deps.team.guard.limits, stops: deps.stops, runs: deps.runs, accounts: deps.work.accounts, others: deps.otherLimits, switcher: deps.limitSwitch });
  if (deps.computer) registerComputerMethods(methods, deps.computer, deps.programs, deps.use);
  if (deps.databases) registerDatabaseMethods(methods, deps.databases);
  if (deps.devices) registerDeviceMethods(methods, deps.devices);
  if (deps.backups) registerBackupMethods(methods, deps.backups);
  if (deps.workflows) registerWorkflowMethods(methods, deps.workflows);
  if (deps.servers) registerServerMethods(methods, deps.servers);
  deps.version?.register(methods);
  if (deps.extensions) registerExtensionMethods(methods, deps.extensions);
  deps.doing?.register(methods);
  const topics: Topics = {
    thread: (conn, msg, ended) => openThreadSub(conn, msg, { store: deps.store, bus: deps.bus, stream: deps.stream }, ended),
    shell: (conn, msg, ended) => openShellSub(conn, msg, { store: deps.store, bus: deps.bus }, ended),
  };
  registerTerminalRoute(app, upgradeWebSocket, deps.work.terminals, () => port);
  registerWsRoute(app, upgradeWebSocket, { bootId, port: () => port, heartbeatMs: opts.heartbeatMs, methods, topics, changes: deps.team.changes });
  if (opts.pageDir) registerPage(app, opts.pageDir, () => port);
  else {
    // `pnpm start` shows the page through Vite, on a port that devices don't get to.
    const built = new Hono();
    registerPage(built, join(import.meta.dirname, "../../frontend/dist"), () => port);
    app.get("*", (c) => (deviceOf(c) === undefined ? c.notFound() : built.fetch(c.req.raw, c.env)));
  }

  return new Promise((resolve, reject) => {
    // Listen errors (port in use, no permission) reject instead of crashing the process.
    const onListenError = (err: Error) => reject(err);
    const server = serve({ fetch: app.fetch, port: opts.port, hostname: opts.hostname ?? "127.0.0.1" }, () => {
      server.off("error", onListenError);
      port = (server.address() as AddressInfo).port;
      resolve({
        port,
        bootId,
        close: () =>
          new Promise<void>((done) => {
            for (const client of wss.clients) client.terminate();
            server.close(() => done());
          }),
      });
    });
    server.once("error", onListenError);
    // On this computer packing the messages only costs time. It is done by the same few helpers that read files, so each one would wait for those.
    server.prependListener("upgrade", (req) => {
      if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? "")) delete req.headers["sec-websocket-extensions"];
    });
    injectWebSocket(server);
    if (deps.devices) deps.devices.app = { request: (req, res) => void server.emit("request", req, res), upgrade: (req, socket, head) => void server.emit("upgrade", req, socket, head) };
  });
}
