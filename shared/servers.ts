/** Servers over ssh and Kubernetes clusters: what the page and the backend say to each other. */

/** `computer` = whatever the ssh of this computer already uses: its settings, its agent, its keys. */
export type SignIn = "password" | "key" | "computer";
/** What agents may do there: nothing, only look, look and ask before each change, or everything but what destroys. */
export type AgentsMay = "no" | "look" | "ask" | "all";
export interface AgentAccess {
  may: AgentsMay;
  /** Only in these of a cluster. Null = everywhere in it. */
  namespaces: string[] | null;
  /** Only for this chat. Null = for every one. */
  threadId: string | null;
  chat: string | null;
  /** Null = until the user switches it off. */
  until: string | null;
}

export interface ServerFields {
  name: string;
  /** To sort by: "production", a customer. Empty = none. */
  group: string;
  host: string;
  port: number;
  /** Empty only with `computer`: then ssh knows it. */
  user: string;
  signIn: SignIn;
  /** Where the key file is. Its content never comes into the app. */
  key: string | null;
}

/** An address in the network at home or in the office. The router gives it, so it can be another one tomorrow. */
export const isNear = (host: string): boolean => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|f[cd][0-9a-f]{2}:)/i.test(host) || /\.(local|lan|home|internal\.lan)$/i.test(host);
/** One that takes ssh in the network of this computer. */
export interface FoundServer {
  host: string;
  port: number;
  /** What the network calls it. */
  name: string | null;
  /** "Ubuntu", if it says so. */
  system: string | null;
  /** It is in the list, maybe with an older address. */
  savedId: string | null;
}
/** One from the settings of ssh on this computer. */
export interface SavedHost {
  name: string;
  host: string;
  port: number;
  user: string;
  key: string | null;
  /** Reached over another server or a program: only "Like in my terminal" gets there. */
  special: boolean;
}
/** A key file on this computer. `used` = the servers it is for, by name. */
export interface SavedKey {
  path: string;
  name: string;
  /** What stands in its public half, often who made it. */
  note: string | null;
  used: string[];
}

/** Where the name is only an address, its group says what it is. */
export const serverWords = ({ name, group, host }: Pick<ServerFields, "name" | "group" | "host">): string => (group !== "" && (name === host || /^[\d.:]+$/.test(name)) ? `${group} (${name})` : name);
const loose = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, "");
/** Those somebody may mean: by name, else by address, else by group. "blue shop" is also "Blue-Shop". */
export function serversCalled<S extends { fields: Pick<ServerFields, "name" | "group" | "host"> }>(all: readonly S[], said: string): S[] {
  const low = said.trim().toLowerCase();
  if (loose(low) === "") return [];
  const ways: ((f: S["fields"]) => boolean)[] = [(f) => f.name.toLowerCase() === low, (f) => loose(f.name) === loose(low), (f) => loose(serverWords(f)) === loose(low), (f) => f.host.toLowerCase() === low, (f) => loose(f.group) === loose(low)];
  for (const is of ways) {
    const hits = all.filter((s) => is(s.fields));
    if (hits.length > 0) return hits;
  }
  return [];
}

/** The server showed a fingerprint nobody said yes to. `before` = the one it had until now. */
export interface HostAsk {
  kind: string;
  fingerprint: string;
  before: string | null;
}

export interface Server {
  id: string;
  fields: ServerFields;
  /** There is a password, or a passphrase of the key, in the Keychain. */
  hasSecret: boolean;
  agents: AgentAccess;
  state: "off" | "connecting" | "on" | "lost";
  problem: string | null;
  /** While it is looked for in the network, and where it was found. */
  note: string | null;
  /** The key file can be read by others, so ssh won't take it. `servers.fixKey` changes that. */
  keyOpen: boolean;
  asks: HostAsk | null;
  fingerprint: string | null;
  /** Since when it is connected. */
  at: string | null;
}

export interface RemoteFile {
  name: string;
  kind: "folder" | "file" | "link" | "other";
  /** Of a link: what it leads to; null = nothing there. */
  to: "folder" | "file" | "other" | null;
  size: number;
  /** Seconds since 1970. */
  at: number;
  /** The lower 12 bits: 0o755. */
  mode: number;
  owner: string;
  group: string;
}

export type FileTask =
  | { do: "folder" | "file"; path: string }
  /** `to` = the whole new path. */
  | { do: "rename"; path: string; to: string }
  /** `to` = the folder it goes into. */
  | { do: "copy" | "move"; paths: string[]; to: string }
  | { do: "delete"; paths: string[] }
  | { do: "mode"; paths: string[]; mode: number };

export type RemoteText = { kind: "text"; text: string; /** Of the content, to see whether somebody else changed it. */ sha: string; size: number; mode: number } | { kind: "binary" | "large"; size: number; mode: number };

export interface Transfer {
  id: string;
  serverId: string;
  way: "up" | "down";
  name: string;
  /** Null = not known yet. */
  bytes: number | null;
  done: number;
  files: number;
  state: "running" | "done" | "stopped" | "failed";
  problem: string | null;
  /** Where it is on this computer, once a download is done. */
  path: string | null;
}

export interface SavedCommand {
  id: string;
  name: string;
  /** `{{service}}` is asked for before it runs. */
  command: string;
  /** Ids of servers, `clusterPlace` or `DOCKER_HERE`. Null = everywhere. */
  servers: string[] | null;
}

export interface CommandRun {
  id: string;
  command: string;
  servers: { id: string; name: string; state: "running" | "done" | "failed" | "stopped"; code: number | null; text: string; /** The beginning was left out. */ cut: boolean; problem: string | null; ms: number }[];
}

export interface PastCommand {
  id: number;
  at: string;
  by: "you" | "agent";
  /** The chat of the agent, while it is there. */
  threadId: string | null;
  chat: string | null;
  agent: string | null;
  place: string;
  where: string;
  command: string;
  /** There is more of `command` or `result`. */
  cut: boolean;
  /** The end of what it wrote. */
  result: string | null;
  /** "Asked you first", "Refused": what became of it, in words. */
  how: string | null;
  code: number | null;
  ms: number | null;
}

// ---------- what runs on a server ----------

/** What can be started and stopped. `id` = its name for the program that looks after it. */
export type AppKind = "service" | "container" | "pm2";
export interface ServerApp {
  kind: AppKind;
  id: string;
  name: string;
  /** Its description, or the image of a container. */
  about: string;
  state: "on" | "off" | "failed" | "changing";
  /** In the server's own words: "running", "Up 3 days". */
  words: string;
  /** Null = not known, or it can't be changed. */
  boot: boolean | null;
  /** One of the parts every system has, or that is off and stays off: only shown with "All". */
  plain: boolean;
  /** Percent of one core, and bytes, of all its processes. */
  cpu: number | null;
  memory: number | null;
  /** Why stopping it is a bad idea, for the user. */
  warn: string | null;
}
export interface ServerProcess {
  pid: number;
  user: string;
  name: string;
  command: string;
  cpu: number | null;
  memory: number | null;
  /** For so long it runs, in seconds. */
  seconds: number | null;
  app: Pick<ServerApp, "kind" | "id"> | null;
  /** It must not be ended from here: the system or this connection would go with it. */
  fixed: boolean;
}
export interface ServerPort {
  port: number;
  proto: "tcp" | "udp";
  address: string;
  /** Others can reach it, unless a firewall is in the way. */
  outside: boolean;
  program: string | null;
  pid: number | null;
  app: Pick<ServerApp, "kind" | "id"> | null;
}
export interface ServerOverview {
  system: { name: string | null; kernel: string | null; host: string | null; up: number | null };
  cpus: number | null;
  load: [number, number, number] | null;
  /** Percent. */
  cpu: number | null;
  memory: { total: number; used: number; swap: number; swapUsed: number } | null;
  disks: { at: string; size: number; used: number }[];
  apps: ServerApp[];
  processes: ServerProcess[];
  ports: ServerPort[];
  /** What could not be seen, and why. */
  notes: string[];
}
export type ServerThing = { kind: AppKind; id: string } | { kind: "process"; pid: number; /** From the list, so another one with the same number is left alone. */ seconds: number | null; name: string };
export type ServerDo = "start" | "stop" | "restart" | "boot" | "noboot" | "end" | "kill";

/** A port of a server or of a cluster that is open on this computer. */
export interface ServerTunnel {
  id: string;
  /** `serverPlace` or `clusterPlace`. */
  place: string;
  /** Here, on 127.0.0.1. */
  here: number;
  /** There: "localhost:5432", "service/web, port 80". */
  to: string;
  name: string | null;
}

// ---------- docker ----------

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: "on" | "off" | "failed" | "changing";
  /** In Docker's own words: "Up 3 days (healthy)". */
  words: string;
  /** `here` = where it is reached from outside of Docker; null = only inside. */
  ports: { here: number | null; inside: number; proto: string }[];
  /** Of docker compose. */
  project: string | null;
}
export interface DockerImage {
  /** What it is removed by: its name, or its number when it has none. */
  id: string;
  name: string | null;
  tag: string;
  /** In Docker's own words: "412MB", "2 weeks ago". */
  size: string;
  made: string;
  used: boolean;
}
export interface DockerVolume {
  id: string;
  project: string | null;
  used: boolean;
}
export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  project: string | null;
  /** Docker's own, which stays. */
  fixed: boolean;
}
export interface DockerLook {
  /** `off` = it is there but does not run. `closed` = this user may not use it. */
  state: "on" | "off" | "missing" | "closed";
  version: string | null;
  /** Set when Docker of this computer works on another one: its address. */
  elsewhere: string | null;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}
export type DockerKind = "container" | "image" | "volume" | "network";
export type DockerDo = "start" | "stop" | "restart" | "remove";
/** Clearing up. Volumes are never in it: data is in them. */
export type DockerClean = "containers" | "images" | "cache";
/** The Docker of a server, or null = of this computer. */
type InDocker = { at: string | null };

// ---------- clusters ----------

export type ClusterKind = "pods" | "deployments" | "statefulsets" | "daemonsets" | "jobs" | "cronjobs" | "services" | "ingresses" | "configmaps" | "secrets" | "volumes" | "nodes" | "events";
export interface Cluster {
  /** The name in the settings of kubectl. */
  context: string;
  name: string;
  /** Only when the name tells it. */
  account: string | null;
  region: string | null;
  /** Of AWS, as the settings name it for signing in. */
  profile: string | null;
  namespace: string | null;
  current: boolean;
  /** Added in the app, so it can be taken away here too. */
  own: boolean;
  agents: AgentAccess;
}
export type Tone = "good" | "ask" | "bad" | "quiet";
export interface ClusterRow {
  /** One of a kind, as kubectl calls it: "deployment", "pod". */
  type: string;
  name: string;
  namespace: string | null;
  state: string;
  tone: Tone;
  /** The columns of its kind, in the order of `heads`. */
  cells: string[];
  /** When it was made, or when an event was last seen. */
  at: string | null;
  labels: Record<string, string>;
  node: string | null;
  /** Thousandths of a core, and bytes. Null = not measured. */
  cpu: number | null;
  memory: number | null;
}
export interface ClusterContainer {
  name: string;
  image: string;
  state: string;
  tone: Tone;
  restarts: number;
  ports: number[];
  /** "asks for 100m CPU, 128Mi; at most 512Mi" */
  limits: string;
  /** It ran before, so its last log is there. */
  before: boolean;
  /** Runs once at the start. */
  first: boolean;
}
export type ClusterDo = "restart" | "scale" | "delete" | "pause" | "resume" | "undo" | "run" | "cordon" | "uncordon" | "drain" | "edit" | "logs" | "shell";
export interface ClusterDetail {
  row: ClusterRow;
  facts: [string, string][];
  containers: ClusterContainer[];
  /** What belongs to it, both ways. */
  related: ClusterRow[];
  events: ClusterRow[];
  can: ClusterDo[];
  replicas: number | null;
  /** That can be opened here. */
  ports: number[];
  /** Of a config map or a secret; values are not here. */
  keys: string[];
}
export interface ClusterOverview {
  /** What is not healthy. */
  problems: ClusterRow[];
  counts: { kind: ClusterKind; all: number; good: number }[];
  /** Only warnings, the newest first. */
  events: ClusterRow[];
  notes: string[];
}
export type ClusterTask = { do: Exclude<ClusterDo, "scale" | "edit" | "logs" | "shell"> } | { do: "scale"; replicas: number };
export interface InCluster {
  context: string;
  /** Null = all of them. */
  namespace: string | null;
}
type Thing = InCluster & { type: string; name: string };

type Size = { cols: number; rows: number };
type Nothing = Record<string, never>;

export interface ServerMethods {
  "servers.list": { params: Nothing; result: { servers: Server[] } };
  /** `secret` null = as it was. `trust` = the fingerprint the user said yes to while trying. */
  "servers.save": { params: { id: string | null; fields: ServerFields; secret: string | null; trust: string | null }; result: Server };
  "servers.remove": { params: { id: string }; result: Nothing };
  /** Signs in once with what is in the form and keeps nothing. */
  "servers.try": { params: { id: string | null; fields: ServerFields; secret: string | null; trust: string | null }; result: { ok: boolean; message: string; keyOpen: boolean; asks: HostAsk | null } };
  /** Answers when it is connected, or why not. */
  "servers.connect": { params: { id: string }; result: Server };
  "servers.trust": { params: { id: string; fingerprint: string }; result: Server };
  "servers.disconnect": { params: { id: string }; result: Server };
  /** Only the user of this computer may read it then. */
  "servers.fixKey": { params: { path: string }; result: Nothing };
  /** The switch "Let agents use this". `for` = until switched off, for an hour, or for one chat. `typed` = the name, for everything on a live one. */
  "servers.letAgents": { params: { place: string; may: AgentsMay; namespaces: string[] | null; for: "open" | "hour" | "chat"; threadId: string | null; typed: string | null }; result: Nothing };
  /** Off at once, and what agents run there now ends. */
  "servers.stopAgents": { params: { place: string }; result: { stopped: number } };
  /** To pick a key file: names only. */
  /** Who takes ssh in the network of this computer. Nobody is signed in to. */
  "servers.scan": { params: Nothing; result: { found: FoundServer[] } };
  /** Servers and keys that ssh has on this computer. */
  "servers.saved": { params: Nothing; result: { hosts: SavedHost[]; keys: SavedKey[] } };
  "servers.keyFiles": { params: { path: string | null }; result: { path: string; parent: string | null; folders: string[]; files: string[] } };

  /** `folder` = where it begins. */
  "servers.terminal": { params: { id: string; folder: string | null } & Size; result: { id: string } };

  /** Read from the server now. */
  "servers.overview": { params: { id: string }; result: { overview: ServerOverview } };
  "servers.about": { params: { id: string; thing: ServerThing }; result: { text: string } };
  /** `password` = for sudo, once; kept in memory while it is connected. `asks` = it is needed, or was not right. */
  "servers.act": { params: { id: string; thing: ServerThing; do: ServerDo; password: string | null }; result: { asks: null | "password" | "again" } };
  /** Goes on until it is ended, or nobody reads it any more. */
  "servers.logs": { params: { id: string; thing: ServerThing }; result: { logId: string } };
  /** From this line on. Waits a bit when there is nothing new. `first` = older ones are gone. `over` = why it ended, or "". */
  "servers.readLog": { params: { logId: string; from: number }; result: { lines: string[]; first: number; next: number; over: string | null } };
  "servers.endLog": { params: { logId: string }; result: Nothing };
  "servers.tunnels": { params: Nothing; result: { tunnels: ServerTunnel[] } };
  "servers.openPort": { params: { id: string; host: string; port: number; name: string | null }; result: ServerTunnel };
  "servers.closePort": { params: { tunnelId: string }; result: Nothing };

  "servers.folder": { params: { id: string; path: string | null }; result: { path: string; files: RemoteFile[]; cut: boolean } };
  "servers.readFile": { params: { id: string; path: string }; result: RemoteText };
  /** `sha` = what it was when it was opened. Something else there now = refused, unless `over`. */
  "servers.writeFile": { params: { id: string; path: string; text: string; sha: string; over: boolean }; result: { sha: string } };
  "servers.files": { params: { id: string; task: FileTask }; result: Nothing };
  "servers.transfers": { params: Nothing; result: { transfers: Transfer[] } };
  /** Into the folder Downloads of this computer. */
  "servers.download": { params: { id: string; paths: string[] }; result: { transferId: string } };
  /** Then each file goes to `PUT /api/servers/upload`, then `servers.endUpload`. */
  "servers.beginUpload": { params: { id: string; to: string; name: string; files: number; bytes: number; replace: boolean }; result: { transferId: string } };
  "servers.endUpload": { params: { transferId: string; problem: string | null }; result: Nothing };
  "servers.stopTransfer": { params: { transferId: string }; result: Nothing };
  "servers.clearTransfers": { params: Nothing; result: Nothing };

  "servers.commands": { params: Nothing; result: { commands: SavedCommand[] } };
  "servers.keepCommand": { params: { id: string | null; name: string; command: string; servers: string[] | null }; result: SavedCommand };
  "servers.forgetCommand": { params: { id: string }; result: Nothing };
  "servers.run": { params: { ids: string[]; command: string }; result: { runId: string } };
  /** Waits a bit when it still runs. */
  "servers.watchRun": { params: { runId: string }; result: CommandRun };
  "servers.stopRun": { params: { runId: string }; result: Nothing };
  /** The newest first; `before` = the id of the last one of the page before. */
  "servers.past": { params: { where: string | null; text: string; by: PastCommand["by"] | null; before?: number }; result: { past: PastCommand[]; more: boolean } };
  "servers.pastOne": { params: { id: number }; result: PastCommand };
  "servers.clearPast": { params: Nothing; result: Nothing };

  "docker.look": { params: InDocker; result: DockerLook };
  /** What agents may do with Docker of this computer. That of a server goes by the server. */
  "docker.agents": { params: Nothing; result: { agents: AgentAccess } };
  /** Takes about 2 seconds, so it is asked for on its own. Percent of one core, and bytes. */
  "docker.usage": { params: InDocker; result: { usage: { id: string; cpu: number | null; memory: number | null }[] } };
  /** How much room it takes, and what could be cleared. */
  "docker.space": { params: InDocker; result: { rows: { what: string; count: string; size: string; free: string }[] } };
  /** Several at once only of containers. `name` = for the history. `password` and `asks` as in `servers.act`. */
  "docker.act": { params: InDocker & { kind: DockerKind; ids: string[]; name: string; do: DockerDo; password: string | null }; result: { asks: null | "password" | "again" } };
  "docker.clean": { params: InDocker & { what: DockerClean; password: string | null }; result: { asks: null | "password" | "again"; freed: string | null } };
  /** Without the values of its variables. */
  "docker.about": { params: InDocker & { id: string }; result: { text: string } };
  "docker.logs": { params: InDocker & { id: string }; result: { logId: string } };
  "docker.shell": { params: InDocker & { id: string } & Size; result: { id: string } };
  /** Starts the app Docker on this Mac. */
  "docker.open": { params: Nothing; result: Nothing };

  "cluster.list": { params: Nothing; result: { clusters: Cluster[] } };
  /** Names of the profiles of AWS on this computer. */
  "cluster.profiles": { params: Nothing; result: { profiles: string[] } };
  /** Into settings of the app, never into the user's own. */
  "cluster.add": { params: { profile: string | null; region: string; name: string }; result: { context: string } };
  "cluster.forget": { params: { context: string }; result: Nothing };
  "cluster.overview": { params: InCluster; result: ClusterOverview };
  /** `kind` = a `ClusterKind`, or a name of `cluster.kinds`. */
  "cluster.rows": { params: InCluster & { kind: string }; result: { heads: string[]; rows: ClusterRow[]; /** CPU and memory are measured there. */ measured: boolean; cut: boolean } };
  /** What this cluster has besides. */
  "cluster.kinds": { params: { context: string }; result: { kinds: { name: string; kind: string; namespaced: boolean }[] } };
  "cluster.detail": { params: Thing; result: ClusterDetail };
  /** Values of secrets are never in it. */
  "cluster.text": { params: Thing & { as: "about" | "yaml" }; result: { text: string } };
  "cluster.act": { params: Thing & { task: ClusterTask }; result: Nothing };
  /** Only over the version it was made from. */
  "cluster.apply": { params: Thing & { yaml: string }; result: Nothing };
  /** Of a pod, or of all pods of what it names. `container` null = all of them. */
  "cluster.logs": { params: Thing & { container: string | null; previous: boolean }; result: { logId: string } };
  "cluster.shell": { params: InCluster & { pod: string; container: string | null } & Size; result: { id: string } };
  "cluster.openPort": { params: Thing & { port: number }; result: ServerTunnel };
}

/** Names a server or cluster: for its terminals, open ports, agents and history. */
export const serverPlace = (id: string): string => `server:${id}`;
export const clusterPlace = (context: string): string => `cluster:${context}`;
/** Docker on this computer. That of a server belongs to the server. */
export const DOCKER_HERE = "docker:here";
export const FIELD = /\{\{\s*([A-Za-z][\w -]{0,40}?)\s*\}\}/g;
/** Its name says that real people use it. */
export const looksLive = (name: string): boolean => /(^|[^a-z])(prod|production|prd|live)([^a-z]|$)/i.test(name);
