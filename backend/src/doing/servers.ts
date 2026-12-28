import { type AgentAccess, clusterPlace, DOCKER_HERE, looksLive, serverPlace, serversCalled, serverWords } from "../../../shared/servers.ts";
import { type Ctx, type Do, exact, fact, listed, maybe, str, theOne, words, wrong } from "./kinds.ts";

const G = "Servers and clusters";
const MAY = { look: "Only look: how it is, logs, what runs", ask: "Look, and ask you before each change" } as const;

async function placeOf(said: string, ctx: Ctx): Promise<{ place: string; name: string; what: string; agents: AgentAccess; href: string; cluster: boolean }> {
  const [{ servers }, { agents }, clusters] = await Promise.all([ctx.read("servers.list", {}), ctx.read("docker.agents", {}), ctx.read("cluster.list", {}).then((r) => r.clusters, () => [])]);
  const all = [
    ...servers.map((s) => ({ place: serverPlace(s.id), name: serverWords(s.fields), what: `Server ${s.fields.user ? `${s.fields.user}@` : ""}${s.fields.host}`, agents: s.agents, href: `/servers/on/${encodeURIComponent(s.id)}`, cluster: false })),
    ...clusters.map((c) => ({ place: clusterPlace(c.context), name: c.name, what: `Kubernetes cluster${c.account ? `, account ${c.account}` : ""}${c.region ? `, ${c.region}` : ""}`, agents: c.agents, href: `/servers/cluster/${encodeURIComponent(c.context)}`, cluster: true })),
    { place: DOCKER_HERE, name: "docker", what: "Docker on this computer", agents, href: "/servers/docker", cluster: false },
  ];
  const called = all.some((p) => [p.name, p.place, p.place.slice(8)].some((n) => n.toLowerCase() === said.toLowerCase())) ? [] : serversCalled(servers, said);
  if (called.length === 1) return all.find((p) => p.place === serverPlace(called[0]!.id))!;
  return theOne(all, said, "server or cluster", (p) => [p.name, p.place, p.cluster ? p.place.slice(8) : null]);
}

/** An agent never gets more than this by a card, and never "everything": that is only on the page. */
const letAgentsUse: Do = {
  kind: "ask",
  name: "let_agents_use",
  group: G,
  methods: ["servers.letAgents"],
  about: "Let agents use a server or cluster that is switched off for them",
  takes: { place: "Its name, as the tool servers lists it", why: "What you need there, in one plain sentence", "level?": "look (left out), or ask = also changes, each one asked", "for?": "chat (left out) or hour", "namespaces?": "In a cluster: only these, as a list" },
  prepare: async (given, ctx) => {
    const at = await placeOf(str(given, "place", 600), ctx);
    const level = maybe(given, "level") ?? "look";
    if (level !== "look" && level !== "ask") throw wrong("`level` is look or ask. Everything can only be picked by the user, on the page Servers.");
    const how = maybe(given, "for") ?? "chat";
    if (how !== "chat" && how !== "hour") throw wrong("`for` is chat or hour.");
    const namespaces = words(given, "namespaces");
    if (namespaces.length > 0 && !at.cluster) throw wrong("Only a cluster has namespaces.");
    const now = at.agents.threadId === null || at.agents.threadId === ctx.threadId ? at.agents.may : "no";
    if (now === "all" || now === level) throw wrong("Agents may do that there already.");
    const live = looksLive(`${at.name} ${at.place}`);
    return {
      words: `Let agents use ${at.name}`,
      yes: level === "look" ? "Let them look" : "Allow, and ask me",
      facts: [exact("Where", at.what), fact("They may", MAY[level]), fact("For", how === "chat" ? "This chat" : "One hour, every chat"), ...(namespaces.length > 0 ? [listed("Only these namespaces", namespaces)] : []), fact("Claude says it needs this", str(given, "why", 500))],
      careful: [...(live && level === "ask" ? ["By its name, real people use this one. “Only look” is safer."] : []), "Another level, or an end to it: on its page under “Agents”."],
      with: { place: at.place, may: level, namespaces: namespaces.length > 0 ? namespaces : null, for: how, href: at.href },
    };
  },
  run: async (step, ctx) => {
    const w = step.with as { place: string; may: "look" | "ask"; namespaces: string[] | null; for: "chat" | "hour"; href: string };
    await ctx.call("servers.letAgents", { place: w.place, may: w.may, namespaces: w.namespaces, for: w.for, threadId: w.for === "chat" ? ctx.threadId : null, typed: null });
    return { said: "Agents may use it now. You can switch it off on its page.", href: w.href };
  },
};

/** The form is filled in, but the user saves it: a password or key is never an agent's business. */
const addServer: Do = {
  kind: "ask",
  name: "add_server",
  group: G,
  methods: [],
  about: "Add a server: opens the form filled in, and the user types the password or picks the key",
  takes: { host: "Its name or address", "user?": "Who signs in", "port?": "Left out = 22", "name?": "What to call it" },
  prepare: async (given, ctx) => {
    const host = str(given, "host", 253);
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$|^[0-9a-fA-F:]{2,45}$/.test(host)) throw wrong("`host` is only a name or an address.");
    const user = maybe(given, "user", 100);
    if (user !== null && !/^[A-Za-z0-9_][A-Za-z0-9._@\\+$-]*$/.test(user)) throw wrong("`user` is not the name of a user.");
    const port = maybe({ port: given.port === undefined ? undefined : String(given.port) }, "port") ?? "22";
    if (!/^\d{1,5}$/.test(port)) throw wrong("`port` is a number.");
    const name = maybe(given, "name", 100) ?? host;
    const there = (await ctx.read("servers.list", {})).servers.find((s) => s.fields.host.toLowerCase() === host.toLowerCase() && s.fields.port === Number(port) && (user === null || s.fields.user === user));
    if (there) throw wrong(`It is saved already, as “${there.fields.name}”.`);
    return { words: `Add the server ${name}`, yes: "Open the form", facts: [exact("Address", `${user === null ? "" : `${user}@`}${host}${port === "22" ? "" : `:${port}`}`)], careful: ["You choose how to sign in and type the password yourself. Agents stay out of it until you let them in."], with: { href: `/servers/new?${new URLSearchParams({ host, port, name, ...(user === null ? {} : { user }) })}` } };
  },
  run: async (step) => ({ said: "The form is ready. Choose how to sign in there, then save.", href: step.with.href as string }),
};

export const SERVER_STEPS: readonly Do[] = [letAgentsUse, addServer];
