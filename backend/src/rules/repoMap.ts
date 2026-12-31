import { basename, join } from "node:path";
import { namesIn, readText, UnreadableFile } from "../skills/files.ts";
import { tilde, type Places } from "../skills/places.ts";
import { once } from "../lib/once.ts";
import { readYaml, YamlError, type Yaml } from "../lib/yaml.ts";

/** One thing a repo shares with others: a stream, a table, a bucket, an API. */
export interface Connection {
  /** `kinesis:tweets-{env}`, `postgres:rewards.rewards.actions`, `api:demo-x/v1`. */
  id: string;
  direction: "in" | "out" | "both";
  what: string;
  /** The variable that holds its name in this repo. */
  config: string | null;
  /** Files where the code uses it. */
  files: string[];
}
export interface RepoFacts {
  /** Its folder under `repos/`. */
  name: string;
  /** "Example-Science-Lab/demo-twitter". */
  github: string | null;
  summary: string;
  /** Shared skills that fit this one. Null = it doesn't say. */
  skills: string[] | null;
  connections: Connection[];
  /** The day of the code its pages were written from. */
  readOn: string | null;
  /** That code: a commit, and the branch or tag it was on. */
  readFrom: { commit: string; branch: string | null; tag: string | null } | null;
  /** Files the connections and deploys are proven with, and what each proves. */
  proof: ReadonlyMap<string, readonly string[]>;
  /** Its file can't be read now; this is what it said before. */
  old?: true;
}
export interface Neighbour {
  name: string;
  github: string | null;
  summary: string;
  /** Its folder in the rules repo. */
  folder: string;
  /** What both use; `direction` as this repo sees it. */
  through: Connection[];
  /** By `id`: what goes from this repo to it, what comes from it, and what both only read or only write. */
  gives: string[];
  takes: string[];
  same: string[];
}
export interface RepoMapView {
  /** Null = the rules repo says nothing about this repo. */
  facts: RepoFacts | null;
  neighbours: Neighbour[];
  /** Files that can't be read, and why. */
  broken: { path: string; why: string }[];
}

export interface WholeMap {
  repos: (RepoFacts & { folder: string; neighbours: Neighbour[] })[];
  broken: RepoMapView["broken"];
}

export const FILE = "repo.yml";
const NOTHING: RepoMapView = { facts: null, neighbours: [], broken: [] };
/** These ids start with the repo they belong to. */
const OWNED = ["api", "package", "config"];

/** What the team rules repo says about how the repos hang together (`repos/<name>/repo.yml`). */
export class RepoMap {
  private readonly places: Pick<Places, "all">;
  /** Read again only when the text is another one. */
  private readonly known = new Map<string, { text: string; facts: RepoFacts | string; /** The last one that could be used. */ good: RepoFacts | null }>();

  constructor(places: Pick<Places, "all">) {
    this.places = places;
  }

  of(projectId: string | null): RepoMapView {
    const all = this.places.all(projectId);
    const team = all.find((p) => p.place === "team");
    const mine = all.find((p) => p.place === "teamRepo");
    if (!team || !mine) return NOTHING;
    const repos = join(team.root, "repos");
    const { read, broken } = this.all(repos);
    const facts = read.find((r) => join(repos, r.name) === mine.root) ?? null;
    return { facts, neighbours: facts ? neighboursOf(facts, read, repos) : [], broken };
  }

  /** Every repo the rules repo knows, with those it shares something with. */
  whole(): WholeMap {
    return once("map", () => this.wholeNow());
  }
  private wholeNow(): WholeMap {
    const team = this.places.all(null).find((p) => p.place === "team");
    if (!team) return { repos: [], broken: [] };
    const repos = join(team.root, "repos");
    const { read, broken } = this.all(repos);
    return { repos: read.map((facts) => ({ ...facts, folder: join(repos, facts.name), neighbours: neighboursOf(facts, read, repos) })), broken };
  }

  /** What stands in the folder of one repo; the text = why its file can't be used, null = it has none. */
  factsIn(folder: string): RepoFacts | string | null {
    const path = join(folder, FILE);
    try {
      const text = readText(path);
      if (text === null) return null;
      const known = this.known.get(path);
      if (known?.text === text) return known.facts;
      const facts = factsOf(basename(folder), text);
      this.known.set(path, { text, facts, good: typeof facts === "string" ? (known?.good ?? null) : facts });
      return facts;
    } catch (err) {
      return err instanceof UnreadableFile ? err.message : "It could not be read.";
    }
  }

  private all(repos: string): { read: RepoFacts[]; broken: RepoMapView["broken"] } {
    return once(`map:${repos}`, () => this.readAll(repos));
  }
  private readAll(repos: string): { read: RepoFacts[]; broken: RepoMapView["broken"] } {
    const read: RepoFacts[] = [];
    const broken: RepoMapView["broken"] = [];
    for (const name of namesIn(repos, "folders")) {
      const facts = this.factsIn(join(repos, name));
      if (typeof facts === "string") {
        broken.push({ path: tilde(join(repos, name, FILE)), why: facts });
        // Somebody is in the middle of writing it: what it said before is still the best there is.
        const good = this.known.get(join(repos, name, FILE))?.good;
        if (good) read.push({ ...good, old: true });
      } else if (facts) read.push(facts);
    }
    return { read, broken };
  }
}

/** The text = why it can't be used. */
export function factsOf(name: string, text: string): RepoFacts | string {
  let given: Yaml;
  try {
    given = readYaml(text);
  } catch (err) {
    if (err instanceof YamlError) return err.message;
    throw err;
  }
  if (!isMap(given)) return "It should start with lines like \"name: …\".";
  const list = (v: Yaml | undefined) => (Array.isArray(v) ? v : []);
  // An empty line after "skills:" means none, as [] does.
  if (given.skills !== undefined && given.skills !== "" && !Array.isArray(given.skills)) return `${lineOf(text, "skills")}Under "skills" there should be a list with one name per line, like "- postgres".`;
  const connections: Connection[] = [];
  for (const [i, c] of list(given.connections).entries()) {
    if (!isMap(c) || typeof c.id !== "string" || !c.id.includes(":")) return `${lineOf(text, "connections", i)}What is listed there under "connections" has no "id" like "kinesis:tweets-{env}".`;
    const direction = c.direction === "in" || c.direction === "out" ? c.direction : "both";
    connections.push({ id: c.id, direction, what: textOf(c.what), config: textOf(c.config) || null, files: filesOf(c.evidence) });
  }
  const proof = new Map<string, string[]>();
  const proves = (thing: string, files: readonly string[]) => files.forEach((f) => proof.set(f, [...new Set([...(proof.get(f) ?? []), thing])]));
  for (const c of connections) proves(c.id, c.files);
  for (const d of list(given.deploys)) if (isMap(d)) proves(textOf(d.name) || textOf(d.target), filesOf(d.evidence));
  const from = isMap(given.read_from) ? given.read_from : null;
  const commit = from === null ? "" : textOf(from.commit);
  const readFrom = /^[0-9a-f]{7,64}$/i.test(commit) ? { commit, branch: textOf(from!.branch) || null, tag: textOf(from!.tag) || null } : null;
  return { name, github: textOf(given.github) || null, summary: textOf(given.summary), skills: given.skills === undefined ? null : list(given.skills).filter((s) => typeof s === "string"), connections, readOn: (isMap(given.read_from) && textOf(given.read_from.date)) || null, readFrom, proof };
}

/** "Line 12: ", where a part of the file begins, or its `nth` entry. Empty when it isn't clear. */
function lineOf(text: string, part: string, nth?: number): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${part}:`));
  if (start < 0) return "";
  if (nth === undefined) return `Line ${start + 1}: `;
  const first = lines.slice(start + 1).find((l) => /^\s*- /.test(l));
  const lead = first?.slice(0, first.indexOf("-") + 2);
  let left = nth;
  for (let i = start + 1; lead !== undefined && i < lines.length && !/^[^\s#-]/.test(lines[i]!); i++) if (lines[i]!.startsWith(lead) && left-- === 0) return `Line ${i + 1}: `;
  return "";
}

function neighboursOf(me: RepoFacts, all: readonly RepoFacts[], repos: string): Neighbour[] {
  const mine = new Map(me.connections.filter((c) => !c.id.startsWith("external:") && !c.id.includes("unresolved:")).map((c) => [c.id, c]));
  const owner = (id: string) => (OWNED.includes(id.split(":")[0]!) ? id.slice(id.indexOf(":") + 1).split("/")[0]!.toLowerCase() : null);
  return all.flatMap((other): Neighbour[] => {
    if (other.name === me.name) return [];
    const theirs = new Map(other.connections.map((c) => [c.id, c]));
    const through = [...mine.values()].filter((c) => theirs.has(c.id) || owner(c.id) === other.name.toLowerCase());
    // They name something of ours that we don't list ourselves.
    for (const c of theirs.values()) if (!mine.has(c.id) && owner(c.id) === me.name.toLowerCase()) through.push({ ...c, config: null, files: [], direction: c.direction === "in" ? "out" : c.direction === "out" ? "in" : "both" });
    if (through.length === 0) return [];
    const gives: string[] = [];
    const takes: string[] = [];
    const same: string[] = [];
    for (const { id, direction: mineIs } of through) {
      const theirsIs = theirs.get(id)?.direction ?? (mineIs === "in" ? "out" : mineIs === "out" ? "in" : "both");
      const [to, from] = [mineIs !== "in" && theirsIs !== "out", mineIs !== "out" && theirsIs !== "in"];
      if (to) gives.push(id);
      if (from) takes.push(id);
      if (!to && !from) same.push(id);
    }
    return [{ name: other.name, github: other.github, summary: other.summary, folder: join(repos, other.name), through, gives, takes, same }];
  });
}

const isMap = (v: Yaml | undefined): v is { [key: string]: Yaml } => typeof v === "object" && !Array.isArray(v);
const filesOf = (v: Yaml | undefined) => [...new Set((Array.isArray(v) ? v : []).filter((e) => typeof e === "string").map((e) => e.replace(/:[\d-]+$/, "")))];
const textOf = (v: Yaml | undefined) => (typeof v === "string" ? v.trim() : "");

const KINDS: Record<string, string> = { kinesis: "stream", kafka: "stream", sqs: "queue", sns: "topic", table: "table", postgres: "table", timescale: "table", mongo: "collection", s3: "files", redis: "cache", api: "API", package: "package", config: "config" };
/** "stream", "table"; its own word when we have none. */
export const kindOf = (id: string): string => KINDS[id.split(":")[0]!] ?? id.split(":")[0]!;
/** "stream tweets-{env}". */
export function thingOf(id: string): string {
  const kind = id.split(":")[0]!;
  return `${KINDS[kind] ?? kind} ${id.slice(kind.length + 1)}`;
}
/** "sends it stream tweets-{env}; reads table x" as this repo sees it. */
export function throughText(through: readonly Connection[], max = 6): string {
  const parts = (["out", "in", "both"] as const).flatMap((way) => {
    const ids = through.filter((c) => c.direction === way).map((c) => thingOf(c.id));
    return ids.length === 0 ? [] : [`${way === "out" ? "this repo writes" : way === "in" ? "this repo reads" : "this repo reads and writes"} ${ids.slice(0, max).join(", ")}${ids.length > max ? ` and ${ids.length - max} more` : ""}`];
  });
  return parts.join("; ");
}

/** An API or package goes before the one that uses it; of a stream or table the reader goes before the writer. */
export function mergeOrder({ facts, neighbours }: RepoMapView, repo: string): { first: "part" | "main"; why: string } | null {
  const to = neighbours.find((n) => n.name.toLowerCase() === repo.toLowerCase());
  if (!to || !facts) return null;
  const owned = to.through.map((c) => c.id).find((id) => OWNED.includes(id.split(":")[0]!));
  if (owned) return owned.slice(owned.indexOf(":") + 1).split("/")[0]!.toLowerCase() === to.name.toLowerCase() ? { first: "part", why: `${facts.name} uses it` } : { first: "main", why: `${to.name} uses it` };
  if (to.gives.length > 0 && to.takes.length === 0) return { first: "part", why: `it reads what ${facts.name} writes` };
  if (to.takes.length > 0 && to.gives.length === 0) return { first: "main", why: `it reads what ${to.name} writes` };
  return null;
}
