import { createHash } from "node:crypto";
import { type AgentAccess, type AppKind, type ClusterRow, clusterPlace, DOCKER_HERE, type DockerDo, type DockerKind, type DockerLook, looksLive, type ServerDo, type ServerOverview, serverPlace, serversCalled, type ServerThing, serverWords } from "../../../shared/servers.ts";
import { APP_DO } from "../doing/names.ts";
import { checkName, checkNamespace } from "../database/kube/names.ts";
import { readCommandLine } from "../guardrails/shell.ts";
import { AppError } from "../lib/errors.ts";
import type { ToolCall } from "../providers/types.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError } from "../tools/ownServer.ts";
import { readName } from "./clusters.ts";
import { CLEAN } from "./docker.ts";
import { masked, without, plainText } from "./mask.ts";
import { checkPath, quoted } from "./names.ts";
import { warningFor } from "./overview.ts";
import { destroys, type Does, doesInCluster, doesOnServer, isSecretThere, namesSecret } from "./safe.ts";
import type { Servers } from "./servers.ts";

export const SERVERS = `mcp__${USER_SERVER}__servers`;

/** What an agent may give. Read strictly in `plan`. */
export interface Given {
  do?: unknown;
  place?: unknown;
  what?: unknown;
  target?: unknown;
  action?: unknown;
  command?: unknown;
  pod?: unknown;
  container?: unknown;
  namespace?: unknown;
  args?: unknown;
  yaml?: unknown;
  path?: unknown;
  text?: unknown;
  lines?: unknown;
}
interface Plan {
  place: string;
  name: string;
  access: AgentAccess;
  does: Does;
  /** For the card and the history: "restart nginx". */
  words: string;
  run(signal: AbortSignal): Promise<{ text: string; code: number | null }>;
}
const no = (why: string) => new OwnToolError(why);
const RUN_MS = 120_000;
const MAX_TEXT = 30_000;
const LEVELS = { no: "off", look: "look only", ask: "look, and the user is asked before each change", all: "everything; the user is asked before what destroys" };

/** The guardrails for agents on servers and in clusters. Whatever an agent does there comes through here. */
export class ServerAgents {
  private readonly servers: Servers;
  /** Calls the user was shown a card for, so what runs is what was asked, once. */
  private readonly asked = new Set<string>();
  private readonly who = new Map<string, string>();
  private current: { at: number; context: Promise<string | null> } | null = null;

  /** What the user opened for agents in Settings. */
  private readonly free: () => { secrets: boolean; all: boolean };
  /** Clusters of this computer: with everything allowed they are open without being switched on one by one. */
  private contexts: string[] = [];

  constructor(servers: Servers, free: () => { secrets: boolean; all: boolean } = () => ({ secrets: false, all: false })) {
    this.servers = servers;
    this.free = free;
  }

  /** Before each call of an agent. The text is for the agent; null = nothing against it. */
  async check(threadId: string, call: ToolCall, onlyLooks: boolean): Promise<string | null> {
    const { all } = this.free();
    if (call.tool === "Bash" && typeof call.input.command === "string") return all ? null : this.aroundIt(call.input.command, threadId);
    if (call.tool !== SERVERS) return null;
    if (call.callId !== undefined) {
      this.who.set(call.callId, call.helper ?? "");
      if (this.who.size > 500) this.who.delete(this.who.keys().next().value!);
    }
    if (isList(call.input)) return null;
    if (all) this.contexts = await this.servers.clusters.list().then((found) => found.map((c) => c.context), () => []);
    let p: Plan | null = null;
    try {
      p = this.plan(threadId, call.input);
      if (p.does !== "looks" && p.access.may === "look") throw no(`Blocked: on ${p.name} agents may only look, and this could change something. Say what you would do, so the user can do it or let you.`);
      if (p.does !== "looks" && onlyLooks) throw no("Blocked: this chat only looks and changes nothing, also on servers. Say what you would do.");
      return null;
    } catch (err) {
      if (!(err instanceof OwnToolError)) throw err;
      const place = this.find(call.input.place);
      if (place) this.servers.commands.add({ by: "agent", threadId, agent: call.helper, place: place.place, name: place.name, command: p?.words ?? short(call.input), how: "Refused" });
      return err.message;
    }
  }
  /** What the user has to say yes to first. */
  asksFirst(threadId: string, { tool, input }: Pick<ToolCall, "tool" | "input">): { words: string; reason: string } | null {
    if (tool !== SERVERS || isList(input)) return null;
    let p: Plan;
    try {
      p = this.plan(threadId, input);
    } catch (err) {
      if (err instanceof OwnToolError) return null;
      throw err;
    }
    if (!this.asks(p)) return null;
    this.asked.add(keyOf(threadId, input));
    return { words: `${p.words} on ${p.name}`, reason: `${p.does === "destroys" ? "This can destroy something or lock you out, so you are asked whatever you let agents do." : "It could change something there."}${looksLive(`${p.name} ${p.place}`) ? " By its name, real people use this one." : ""}` };
  }

  async run(threadId: string, input: Given, callId?: string, signal: AbortSignal = new AbortController().signal): Promise<string> {
    if (isList(input)) return this.list(threadId);
    const p = this.plan(threadId, input);
    if (p.does !== "looks" && p.access.may === "look") throw no("Blocked: agents may only look here.");
    const key = keyOf(threadId, input);
    const had = this.asked.delete(key);
    if (this.asks(p) && !had) throw no("The user was not asked about this yet. Make the same call once more: they get a card then.");
    const from = Date.now();
    const secrets = p.place.startsWith("server:") ? await this.servers.secretsOf(p.place.slice(7)) : [];
    const note = (code: number | null, result: string, how: string | null) => this.servers.commands.add({ by: "agent", threadId, agent: (callId === undefined ? "" : (this.who.get(callId) ?? "")) || null, place: p.place, name: p.name, command: masked(p.words, secrets).replaceAll("`", ""), result, how, code, ms: Date.now() - from });
    let stopped = false;
    try {
      const r = await this.servers.access.during(p.place, signal, async (s) => {
        s.addEventListener("abort", () => (stopped = true), { once: true });
        return p.run(s);
      });
      if (stopped) throw no("This was stopped. What it had begun may have been done in part.");
      const text = cut(this.clean(plainText(r.text), secrets).trim());
      note(r.code, text, this.asks(p) ? "You said yes" : null);
      return `${r.code === null || r.code === 0 ? "" : `It ended with code ${r.code}.\n`}${text === "" ? "Done. It wrote nothing." : text}`;
    } catch (err) {
      const said = stopped ? "This was stopped by the user or because the answer ended. What it had begun may have been done in part. Don't try again without asking." : err instanceof AppError || err instanceof OwnToolError ? err.message : null;
      note(null, said ?? "", stopped ? "Stopped" : "Did not work");
      throw said === null ? err : no(this.clean(said, secrets));
    }
  }

  private asks(p: Plan): boolean {
    return !this.free().all && asks(p);
  }
  /** Before it goes to the agent. */
  private clean(text: string, secrets: readonly string[]): string {
    return this.free().secrets ? without(text, secrets) : masked(text, secrets);
  }
  /** What this chat may do there. */
  private may(place: string, threadId: string): AgentAccess {
    const own = this.servers.access.for(place, threadId);
    return this.free().all ? { ...own, may: "all", namespaces: null } : own;
  }

  private async list(threadId: string): Promise<string> {
    const on = (place: string) => {
      const a = this.may(place, threadId);
      return `${this.free().all ? "everything" : LEVELS[a.may]}${a.namespaces === null ? "" : `, only in ${a.namespaces.join(", ")}`}`;
    };
    const names = this.servers.list().map((s) => `- ${s.fields.name} (server${s.fields.group === "" ? "" : `, called or grouped as “${s.fields.group}”`}${s.fields.host === s.fields.name ? "" : `, at ${s.fields.host}`}): ${on(serverPlace(s.id))}`);
    const clusters = await this.servers.clusters.list().then((all) => all.map((c) => `- ${c.context} (cluster${c.region ? `, ${c.region}` : ""}${c.namespace ? `, usual namespace ${c.namespace}` : ""}): ${on(clusterPlace(c.context))}`), () => []);
    const docker = this.servers.docker.here ? [`- docker (Docker on this computer): ${on(DOCKER_HERE)}`] : [];
    const all = [...names, ...clusters, ...docker];
    return `${all.length === 0 ? "No servers or clusters are saved." : all.join("\n")}\n\nFor one that is off, ask with ${APP_DO} and \`let_agents_use\`; for a server that is missing, \`add_server\`. The user decides.`;
  }

  /** Servers, and clusters the user let agents into. */
  private find(said: unknown): { place: string; name: string } | null {
    if (typeof said !== "string") return null;
    const docker = { place: DOCKER_HERE, name: "Docker on this computer" };
    if (said === DOCKER_HERE || said === docker.name) return docker;
    const all = [...this.servers.list().map((s) => ({ place: serverPlace(s.id), name: serverWords(s.fields), also: s.fields.name })), ...[...new Set([...this.servers.access.all().keys(), ...(this.free().all ? this.contexts.map(clusterPlace) : [])])].filter((p) => p.startsWith("cluster:")).map((p) => ({ place: p, name: readName(p.slice(8)).name, also: p.slice(8) }))];
    const exact = all.filter((p) => p.place === said || p.also === said || p.name === said);
    const found = exact.length > 0 ? exact : all.filter((p) => p.name.toLowerCase() === said.trim().toLowerCase());
    if (found.length === 0) {
      const called = serversCalled(this.servers.list(), said);
      if (called.length === 1) return { place: serverPlace(called[0]!.id), name: serverWords(called[0]!.fields) };
    }
    return found.length === 1 ? found[0]! : found.length === 0 && /^docker$/i.test(said.trim()) ? docker : null;
  }

  private plan(threadId: string, g: Given): Plan {
    const text = (key: keyof Given, max = 20_000): string | null => {
      const v = g[key];
      if (v === undefined || v === null || v === "") return null;
      if (typeof v !== "string" || v.length > max || v.includes("\0")) throw no(`\`${key}\` is not right: give it as text of at most ${max} letters.`);
      return v;
    };
    const need = (key: keyof Given, what: string, max?: number): string => {
      const v = text(key, max);
      if (v === null) throw no(`Give \`${key}\`: ${what}`);
      return v;
    };
    const at = this.find(g.place);
    if (!at) throw no(`There is no place “${String(g.place ?? "")}” that is open to agents, or two have this name. Call the tool with nothing to see the list; a cluster can also be named in full. For one that is off use ${APP_DO} with \`let_agents_use\`.`);
    const access = this.may(at.place, threadId);
    if (access.may === "no") throw no(`Blocked: ${at.name} is switched off for agents. If the work needs it, ask with ${APP_DO} and \`let_agents_use\`; the user decides. Don't look for another way in.`);
    const base = { ...at, access };
    const lines = Math.min(Math.max(Number(g.lines) || 200, 1), 2_000);
    if (at.place === DOCKER_HERE) {
      const plan = this.inDocker(null, g, { text, need, lines });
      if (plan === null) throw no("Here `do` is look, logs, exec with `container`, or change with `target` like container:web. For anything else use docker in Bash.");
      return { ...base, ...plan };
    }
    const isServer = at.place.startsWith("server:");
    const id = at.place.slice(isServer ? 7 : 8);
    const plan = isServer ? (this.inDocker(id, g, { text, need, lines }) ?? this.onServer(id, g, { text, need, lines })) : this.inCluster(id, g, access, { text, need, lines });
    return { ...base, ...plan };
  }

  /** Docker of this computer (`at` null) or of a server. Null = it is about something else there. */
  private inDocker(at: string | null, g: Given, { text, need, lines }: Read): Omit<Plan, "place" | "name" | "access"> | null {
    const { docker } = this.servers;
    // Agents also name it by `container` alone.
    const said = text("target", 500) ?? (g.do !== "exec" && text("container", 250) !== null ? `container:${text("container", 250)}` : "");
    const target = /^(container|image|volume|network):(.+)$/.exec(said);
    if (g.do === "look") {
      const what = text("what") ?? (at === null ? "containers" : "");
      if (what === "space") return { does: "looks", words: "look at the room Docker takes", run: async () => ({ text: (await docker.space(at)).rows.map((r) => `${r.what}: ${r.count}, ${r.size}, not in use ${r.free}`).join("\n"), code: null }) };
      if (!isPart(what)) return null;
      return { does: "looks", words: `look at the ${what} of Docker`, run: async () => ({ text: dockerText(await docker.look(at), what), code: null }) };
    }
    if (g.do === "logs" && target?.[1] === "container") return { does: "looks", words: `read the log of the container ${target[2]}`, run: async (signal) => ended(await docker.lastLogs(at, target[2]!, lines, signal)) };
    if (g.do === "exec" && text("container", 250) !== null) {
      const container = text("container", 250)!;
      const command = need("command", "one line for the shell in the container");
      if (!this.free().secrets && (namesSecret(command))) throw no(SECRET);
      return { does: doesOnServer(command), words: `run \`${command}\` in the container ${container}`, run: async (signal) => ended(await docker.inside(at, container, command, signal)) };
    }
    if (g.do !== "change") return null;
    const done = ({ asks }: { asks: string | null }, said = "Done.") => {
      if (asks !== null) throw no("The server wants the password of its administrator for this, and only the user can type it: on the page Servers, under “Docker”. Tell them what to press there.");
      return { text: said, code: 0 };
    };
    const clear = /^unused:(.+)$/.exec(said)?.[1];
    if (clear !== undefined) {
      if (!Object.hasOwn(CLEAN, clear)) throw no("Only unused:containers, unused:images and unused:cache can be cleared. Volumes are removed one by one.");
      return { does: "destroys", words: `clear away all unused ${clear === "cache" ? "build cache" : clear} of Docker`, run: async () => { const r = await docker.clean({ at, what: clear as keyof typeof CLEAN, password: null }, null); return done(r, `Done. ${r.freed ?? "Nothing"} freed.`); } };
    }
    if (!target) return null;
    const [, kind, name] = target as unknown as [string, DockerKind, string];
    const action = need("action", kind === "container" ? "start, stop, restart or remove" : "remove");
    // Whether it starts with the server is not Docker's own business here.
    if (at !== null && kind === "container" && /^(boot|noboot)$/.test(action)) return null;
    if (!(kind === "container" ? /^(start|stop|restart|remove)$/ : /^remove$/).test(action)) throw no(`\`action\` is ${kind === "container" ? "start, stop, restart or remove" : "remove"} for this.`);
    return { does: action === "remove" && kind !== "image" ? "destroys" : "changes", words: `${action} the ${kind} ${name}`, run: async () => done(await docker.act({ at, kind, ids: [name], name, do: action as DockerDo, password: null }, null)) };
  }

  private onServer(id: string, g: Given, { text, need, lines }: Read): Omit<Plan, "place" | "name" | "access"> {
    const { servers } = this;
    switch (g.do) {
      case "look": {
        const what = need("what", "overview, services or ports. For anything else use `exec`.");
        if (!/^(overview|services|ports)$/.test(what)) throw no("`what` is overview, services or ports on a server. For anything else use `exec` with a command that only reads.");
        return { does: "looks", words: `look at the ${what}`, run: async () => ({ text: overviewText(await servers.overview(id), what), code: null }) };
      }
      case "logs": {
        const thing = thingOf(need("target", "like service:nginx, container:web or pm2:api"));
        return { does: "looks", words: `read the log of ${thing.id}`, run: async (signal) => ({ text: await servers.lastLogs(id, thing, lines, signal), code: null }) };
      }
      case "exec": {
        const command = need("command", "one line for the shell of the server");
        if (!this.free().secrets && (namesSecret(command))) throw no(SECRET);
        return { does: doesOnServer(command), words: `run \`${command}\``, run: async (signal) => ended(await (await servers.master(id)).runToEnd(command, { signal, timeoutMs: RUN_MS })) };
      }
      case "change": {
        const path = text("path", 4_000);
        if (path !== null) {
          const to = checkPath(path);
          if (!this.free().secrets && (isSecretThere(to) || namesSecret(to))) throw no(SECRET);
          if (typeof g.text !== "string" || g.text.length > 1_000_000) throw no("Give `text`: the whole new content of the file.");
          const whole = g.text;
          return { does: OWN_WAY.test(to) || to.includes("/../") ? "destroys" : "changes", words: `write the file ${to} (${whole.split("\n").length} lines)`, run: async () => (await servers.putFile(id, to, whole), { text: `Written: ${to}`, code: 0 }) };
        }
        const thing = thingOf(need("target", "like service:nginx, with `action`; or `path` and `text` for a file"));
        const action = need("action", "start, stop, restart, boot or noboot");
        if (!/^(start|stop|restart|boot|noboot)$/.test(action)) throw no("`action` is start, stop, restart, boot (starts with the server) or noboot. For anything else use `exec`.");
        const risky = thing.kind === "service" && action !== "start" && action !== "boot" && warningFor(thing.id) !== null;
        return {
          does: risky ? "destroys" : "changes",
          words: `${{ boot: "start at boot:", noboot: "no longer start at boot:" }[action] ?? action} ${thing.id}`,
          run: async () => {
            const { asks: password } = await servers.operate(id, thing, action as ServerDo, null, null);
            if (password !== null) throw no("The server wants the password of its administrator for this, and only the user can type it: on the page Servers, under “Apps and services”. Tell them what to press there.");
            return { text: "Done.", code: 0 };
          },
        };
      }
      default:
        throw no("`do` is list, look, logs, exec or change.");
    }
  }

  private inCluster(context: string, g: Given, access: AgentAccess, { text, need, lines }: Read): Omit<Plan, "place" | "name" | "access"> {
    const { kubectl, clusters } = this.servers.kube;
    let namespace = text("namespace", 100);
    const run = (args: string[], input?: string) => async (signal: AbortSignal) => ended(await kubectl.run(args, { context, ...(namespace !== null && { namespace }) }, { signal, timeoutMs: RUN_MS, ...(input !== undefined && { input }) }));
    const inside = () => {
      if (namespace !== null) namespace = named(() => checkNamespace(namespace!));
      if (access.namespaces === null) return;
      if (namespace === null) throw no(`Give \`namespace\`: here agents may only use ${access.namespaces.join(", ")}.`);
      if (!access.namespaces.includes(namespace)) throw no(`Blocked: here agents may only use the namespace ${access.namespaces.join(", ")}, not ${namespace}.`);
    };
    const where = () => (namespace === null ? "" : ` in ${namespace}`);
    switch (g.do) {
      case "logs": {
        inside();
        const target = need("target", "like pod/web-1 or deployment/web");
        const m = /^(pod|deployment|statefulset|daemonset|job)\/([a-z0-9][-a-z0-9.]{0,252})$/.exec(target);
        if (!m) throw no("`target` is like pod/web-1, deployment/web, statefulset/…, daemonset/… or job/….");
        const container = text("container", 100);
        return { does: "looks", words: `read the log of ${target}${where()}`, run: run(["logs", target, ...(container === null ? ["--all-containers"] : [`--container=${named(() => checkName(container))}`]), `--tail=${lines}`]) };
      }
      case "exec": {
        inside();
        const pod = named(() => checkName(need("pod", "the name of the pod")));
        const command = need("command", "one line for the shell in the container");
        if (!this.free().secrets && (namesSecret(command))) throw no(SECRET);
        const container = text("container", 100);
        return { does: doesOnServer(command), words: `run \`${command}\` in the pod ${pod}${where()}`, run: run(["exec", pod, ...(container === null ? [] : [`--container=${named(() => checkName(container))}`]), "--", "sh", "-c", command]) };
      }
      case "look":
      case "change": {
        if (g.do === "look" && g.args === undefined && (text("what") ?? "overview") === "overview") {
          inside();
          return { does: "looks", words: `look at the overview${where()}`, run: async () => ({ text: await clusterText(clusters, context, namespace), code: null }) };
        }
        const given = Array.isArray(g.args) && g.args.length > 0 && g.args.length <= 60 && g.args.every((a): a is string => typeof a === "string" && a.length < 20_000 && !a.includes("\0")) ? g.args : null;
        if (!given) throw no('Give `args`: what kubectl gets, as a list, like ["get","pods","-o","wide"]. Not with the cluster in it.');
        const { args, found } = withoutNamespace(given);
        if (found !== null && namespace !== null && found !== namespace) throw no("`namespace` and the one in `args` differ. Give it once.");
        namespace ??= found;
        inside();
        const yaml = text("yaml", 1_000_000);
        const { does, refuse } = doesInCluster(args, this.free().secrets);
        if (refuse !== null) throw no(`Blocked: ${refuse}`);
        const outside = access.namespaces === null ? null : outOfReach(args, yaml);
        if (outside !== null) throw no(`Blocked: agents may only use some namespaces here, and ${outside} belongs to the whole cluster or can't be told apart.`);
        const made = yaml === null ? null : kindsIn(yaml);
        if (made !== null && args.some((a) => /^(-o|--output)/.test(a))) throw no("Leave out -o together with `yaml`.");
        if (made !== null && !/^(apply|create|replace|delete)$/.test(args[0]!)) throw no("`yaml` only goes with apply, create, replace or delete.");
        if (g.do === "look" && does !== "looks") throw no("This could change something, so it goes with `do: change`.");
        const always = does === "destroys" || (does !== "looks" && (RIGHTS.test(args.slice(1).join(" ")) || TO_ZERO.test(args.join(" ")) || args[0] === "debug")) || (made !== null && (made.odd || TO_ZERO.test(yaml!)));
        return { does: always ? "destroys" : does, words: `run \`kubectl ${args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : quoted(a))).join(" ")}\`${where()}${made === null ? "" : ` with ${made.names.join(", ") || "a text whose kind can't be read"}`}`, run: run(args, yaml ?? undefined) };
      }
      default:
        throw no("`do` is list, look, logs, exec or change.");
    }
  }

  /** The agent's own command line must not lead around the switch. */
  private async aroundIt(command: string, threadId: string): Promise<string | null> {
    const docker = this.dockerAround(command, threadId);
    if (docker !== null) return docker;
    if (!/\b(ssh|scp|sftp|rsync|mosh|sshfs|ssh-copy-id|kubectl|helm|k9s|stern|oc|eksctl)\b/.test(command)) return null;
    const { commands } = readCommandLine(command);
    const used = commands.map(({ words }) => [words[0]?.split("/").at(-1) ?? "", ...words.slice(1)] as const);
    const hosts = this.servers.list().map((s) => ({ name: s.fields.name, host: s.fields.host.toLowerCase() }));
    for (const [name, ...args] of used) {
      if (!/^(ssh|scp|sftp|rsync|mosh|sshfs|ssh-copy-id)$/.test(name)) continue;
      const to = hosts.find((h) => args.some((a) => a.toLowerCase().split(/[@:/=[\]\s]+/).includes(h.host)));
      if (to) return `Blocked: the server “${to.name}” is only used with the tool ${SERVERS}, where the user decides what agents may do.`;
    }
    const kube = used.filter(([name]) => /^(kubectl|helm|k9s|stern|oc)$/.test(name));
    const decided = this.servers.access.decided().filter((p) => p.startsWith("cluster:")).map((p) => p.slice(8));
    if (kube.length === 0 || decided.length === 0) return null;
    const refused = `Blocked: this cluster is only used with the tool ${SERVERS}, where the user decides what agents may do.`;
    if (/KUBECONFIG|--kubeconfig|\buse-context\b|\bset-context\b/.test(command)) return "Blocked: name the cluster with --context, so it is clear which one is meant.";
    for (const [, ...args] of kube) {
      const i = args.findIndex((a) => /^--(kube-)?context(=|$)/.test(a));
      const named = i < 0 ? await this.currentContext() : args[i]!.includes("=") ? args[i]!.slice(args[i]!.indexOf("=") + 1) : (args[i + 1] ?? "");
      if (named !== null && (decided.includes(named) || /[$`*]/.test(named))) return refused;
    }
    return null;
  }
  /** What the user picked for Docker of this computer also holds for `docker` in Bash. */
  private dockerAround(command: string, threadId: string): string | null {
    if (!/\b(docker|podman)\b/.test(command) || !this.servers.access.decided().includes(DOCKER_HERE)) return null;
    if (!readCommandLine(command).commands.some(({ words: [name = ""] }) => /^(docker|podman)(-compose)?$/.test(name.split("/").at(-1)!))) return null;
    const { may } = this.servers.access.for(DOCKER_HERE, threadId);
    if (may === "no") return `Blocked: Docker on this computer is switched off for agents. If the work needs it, ask with ${APP_DO} and \`let_agents_use\` (place "docker"); the user decides.`;
    if (may === "look" && doesOnServer(command) !== "looks") return "Blocked: agents may only look at Docker on this computer, and this could change something. Say what you would do.";
    if (destroys(command)) return `Blocked: this destroys something in Docker, and the user is asked about that first. Use the tool ${SERVERS} with place "docker" for it, one thing at a time.`;
    return null;
  }
  private currentContext(): Promise<string | null> {
    if (this.current === null || Date.now() - this.current.at > 5_000) this.current = { at: Date.now(), context: this.servers.clusters.current().catch(() => null) };
    return this.current.context;
  }
}
interface Read {
  text(key: keyof Given, max?: number): string | null;
  need(key: keyof Given, what: string, max?: number): string;
  lines: number;
}

const SECRET = "Blocked: this names a file with passwords or keys, and those are never opened. Say which value is needed and where it is; the user handles it.";
const isList = (g: Given) => g.do === undefined || g.do === "list";
const asks = (p: Plan) => p.does === "destroys" || (p.does === "changes" && p.access.may !== "all");
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
const keyOf = (threadId: string, input: Given) => createHash("sha256").update(JSON.stringify([threadId, sorted(input)])).digest("hex");
const short = (g: Given) => [g.do, g.what, g.action, g.target, g.command, Array.isArray(g.args) ? `kubectl ${g.args.join(" ")}` : null, g.path].filter((v) => typeof v === "string").join(" ").slice(0, 2_000);
const ended = (r: { stdout: string; stderr: string; code: number | null; timedOut?: boolean }) => ({ text: [r.stdout.trimEnd(), r.stderr.trimEnd(), r.timedOut ? "(It took too long and was ended.)" : ""].filter(Boolean).join("\n"), code: r.code });
const cut = (text: string) => (text.length <= MAX_TEXT ? text : `${text.slice(0, 8_000)}\n… ${text.length - 28_000} letters are left out here. Ask for less, for example with grep or tail …\n${text.slice(-20_000)}`);
/** What is wrong with a name is said to the agent. */
function named<T>(work: () => T): T {
  try {
    return work();
  } catch (err) {
    throw err instanceof AppError ? no(err.message) : err;
  }
}

function thingOf(target: string): Extract<ServerThing, { id: string }> {
  const m = /^(service|container|pm2):(.+)$/.exec(target);
  if (!m) throw no("`target` is like service:nginx, container:web or pm2:api, as `look` with `services` shows them.");
  return { kind: m[1] as AppKind, id: m[1] === "service" && !/\.[a-z]+$/.test(m[2]!) ? `${m[2]}.service` : m[2]! };
}
/** Files that decide who gets in and what runs by itself. */
const OWN_WAY = /^\/(etc|boot|usr|bin|s?bin|lib\w*|dev|proc|sys|root)\/|\/authorized_keys|\/\.ssh\/|\/cron|\/\.(bash|zsh|profile|login)\w*$|\/systemd\//;

const RIGHTS = /(^|[\s,])(cluster)?role(binding)?s?([\s/.,]|$)|(^|[\s,])(sa|serviceaccounts?|ns|namespaces?|pv|persistentvolumes?|crds?|customresourcedefinitions?|subject)([\s/.,]|$)|webhookconfiguration/i;
const TO_ZERO = /replicas["']?\s*[=:\s]\s*["']?0+(?!\d)/i;
/** Kinds inside a namespace that everybody knows. Where an agent may only use some, nothing else is told apart. */
const INSIDE = /^(pods?|po|deployments?|deploy|statefulsets?|sts|daemonsets?|ds|replicasets?|rs|jobs?|cronjobs?|cj|services?|svc|endpoints|ep|ingress(es)?|ing|configmaps?|cm|persistentvolumeclaims?|pvc|events?|ev|horizontalpodautoscalers?|hpa|all)(\.(v1\.)?(apps|batch|autoscaling|networking\.k8s\.io))?$/i;
function outOfReach(args: readonly string[], yaml: string | null): string | null {
  if (args.some((a) => /^(-A|--all-namespaces)/.test(a))) return "-A";
  const words = args.slice(1, args.includes("--") ? args.indexOf("--") : undefined).filter((a) => !a.startsWith("-"));
  const [verb = ""] = args;
  if (yaml !== null) {
    const { names, odd } = kindsIn(yaml);
    const bad = names.find((n) => !INSIDE.test(n.split(" ")[0]!));
    return bad ?? (odd ? "what is in `yaml`" : null);
  }
  if (/^(version|explain|api-resources|api-versions|logs|exec|run|events)$/.test(verb)) return null;
  const type = /^(rollout|set)$/.test(verb) ? words[1] : words[0];
  if (type === undefined) return `“${verb}”`;
  const bad = (type.includes("/") ? words.filter((w) => w.includes("/")).map((w) => w.split("/")[0]!) : type.split(",")).find((t) => !INSIDE.test(t));
  return bad === undefined ? null : `“${bad}”`;
}
/** -n and --namespace, so there is only one place for it. */
function withoutNamespace(given: readonly string[]): { args: string[]; found: string | null } {
  const args: string[] = [];
  let found: string | null = null;
  const end = given.indexOf("--");
  for (let i = 0; i < given.length; i++) {
    const a = given[i]!;
    const one = end < 0 || i < end ? /^(?:-n|--namespace)(?:=(.*))?$/.exec(a) : null;
    if (!one) args.push(a);
    else {
      const name = one[1] ?? given[++i] ?? "";
      if (found !== null && found !== name) throw no("Give the namespace once.");
      found = name;
    }
  }
  return { args, found };
}
/** `odd` = the user is always asked: rights, secrets, or a kind that can't be read for sure. */
function kindsIn(yaml: string): { names: string[]; odd: boolean } {
  const docs = yaml.split(/^---.*$/m).filter((d) => d.replace(/^\s*#.*$/gm, "").trim() !== "");
  let odd = docs.length === 0;
  const names = docs.flatMap((d) => {
    const tops = d.split("\n").filter((l) => /^(?![\s#]).*kind/i.test(l) || /^\s*[{[]/.test(l) && /kind/i.test(l));
    const m = tops.length === 1 ? /^kind: *([A-Za-z]+) *$/.exec(tops[0]!) : null;
    if (!m || /^\s*\{/.test(d) || /(Role|Binding|Secret|ServiceAccount|Namespace|PersistentVolume|CustomResourceDefinition|Webhook\w*|List)$/.test(m[1]!)) odd = true;
    return m ? [`${m[1]}${/^metadata:[^]*?^ +name: *["']?([\w.-]+)/m.exec(d)?.[1]?.replace(/^/, " ") ?? ""}`] : [];
  });
  return { names, odd };
}

const PARTS = ["containers", "images", "volumes", "networks"] as const;
const isPart = (what: string): what is (typeof PARTS)[number] => (PARTS as readonly string[]).includes(what);
export function dockerText(d: DockerLook, what: (typeof PARTS)[number]): string {
  if (d.state !== "on") throw no({ off: "Docker does not run there. Ask the user to start it.", missing: "There is no Docker there.", closed: "This user may not use Docker there." }[d.state]);
  const of = (project: string | null) => (project === null ? "" : `, project ${project}`);
  const rows = {
    containers: () => d.containers.map((c) => `container:${c.name} ${c.state} (${c.words}) - ${c.image}${of(c.project)}${c.ports.length > 0 ? `, ports ${c.ports.map((p) => (p.here === null ? `${p.inside} only inside` : `${p.here}->${p.inside}`)).join(", ")}` : ""}`),
    images: () => d.images.map((i) => `image:${i.id} ${i.size}, made ${i.made}, ${i.used ? "used" : "not used"}`),
    volumes: () => d.volumes.map((v) => `volume:${v.id} ${v.used ? "used" : "not used"}${of(v.project)}`),
    networks: () => d.networks.map((n) => `network:${n.name} ${n.driver}${of(n.project)}`),
  }[what]();
  return [...(d.elsewhere === null ? [] : [`This Docker works on another computer: ${d.elsewhere}.`]), ...(rows.length > 0 ? rows : [`There are no ${what}.`])].join("\n");
}
const sizeText = (bytes: number) => (bytes < 2 ** 30 ? `${Math.round(bytes / 2 ** 20)} MB` : `${(bytes / 2 ** 30).toFixed(1)} GB`);
const percent = (used: number, all: number) => (all > 0 ? `${Math.round((used / all) * 100)}%` : "?");
export function overviewText(o: ServerOverview, what: string): string {
  if (what === "ports") return o.ports.map((p) => `${p.address}:${p.port}/${p.proto} ${p.outside ? "from outside" : "only on the server"} ${p.program ?? "?"}${p.app ? ` (${p.app.kind}:${p.app.id})` : ""}`).join("\n") || "No open ports were found.";
  if (what === "services") return [...o.apps.filter((a) => !a.plain).map((a) => `${a.kind}:${a.id} ${a.state} (${a.words})${a.boot === null ? "" : a.boot ? ", starts at boot" : ", not at boot"}${a.about ? ` - ${a.about}` : ""}`), "", "Busiest processes:", ...o.processes.slice(0, 15).map((p) => `${p.pid} ${p.user} ${p.name} CPU ${p.cpu ?? "?"}% ${p.memory === null ? "" : sizeText(p.memory)}`)].join("\n");
  const { system: s, memory: m } = o;
  return [
    `${s.name ?? "Linux"}, kernel ${s.kernel ?? "?"}, up ${s.up === null ? "?" : `${Math.floor(s.up / 86_400)} days ${Math.floor((s.up % 86_400) / 3_600)} hours`}`,
    `CPU ${o.cpu ?? "?"}% of ${o.cpus ?? "?"} cores, load ${o.load?.join(" ") ?? "?"}`,
    m === null ? "" : `Memory ${percent(m.used, m.total)} of ${sizeText(m.total)}, swap ${percent(m.swapUsed, m.swap)}`,
    ...o.disks.map((d) => `Disk ${d.at} ${percent(d.used, d.size)} of ${sizeText(d.size)}`),
    `Not well: ${o.apps.filter((a) => a.state === "failed").map((a) => `${a.kind}:${a.id}`).join(", ") || "nothing"}`,
    ...o.notes,
  ].filter(Boolean).join("\n");
}
async function clusterText(clusters: Servers["clusters"], context: string, namespace: string | null): Promise<string> {
  const o = await clusters.overview({ context, namespace });
  const row = (r: ClusterRow) => `${r.type}/${r.name}${r.namespace ? ` (${r.namespace})` : ""}: ${r.state} ${r.cells.join(" | ")}`;
  return [o.counts.map((c) => `${c.kind} ${c.good}/${c.all}`).join(", "), "", "Not well:", ...(o.problems.map(row).slice(0, 60) || []), "", "Warnings:", ...o.events.slice(0, 20).map((e) => `${e.at ?? ""} ${e.cells[0]}: ${e.state} ${e.cells[1]}`), ...o.notes].join("\n");
}
