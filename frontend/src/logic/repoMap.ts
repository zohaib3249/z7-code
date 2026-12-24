import type { MappedRepo, SharedThing } from "../../../shared/protocol.ts";

/** A thing with every repo that uses it. */
export interface Shared {
  id: string;
  kind: string;
  name: string;
  writers: string[];
  readers: string[];
}

/** What at least two repos use, most used first. */
export function sharedThings(repos: readonly MappedRepo[]): Shared[] {
  const by = new Map<string, Shared>();
  const at = (t: SharedThing | { id: string; kind: string; name: string }) => {
    let s = by.get(t.id);
    if (!s) by.set(t.id, (s = { id: t.id, kind: t.kind, name: t.name, writers: [], readers: [] }));
    return s;
  };
  const near = new Set(repos.flatMap((r) => r.near.flatMap((n) => [...n.gives, ...n.takes, ...n.same])));
  for (const r of repos)
    for (const t of r.things) {
      if (!near.has(t.id)) continue;
      const s = at(t);
      if (t.direction !== "in") s.writers.push(r.name);
      if (t.direction !== "out") s.readers.push(r.name);
    }
  // An API belongs to a repo that may not list it itself.
  for (const r of repos)
    for (const n of r.near) {
      for (const id of n.gives) add(by.get(id)?.readers, n.name);
      for (const id of n.takes) add(by.get(id)?.writers, n.name);
    }
  return [...by.values()].sort((a, b) => users(b) - users(a) || a.name.localeCompare(b.name));
}
const users = (s: Shared) => new Set([...s.writers, ...s.readers]).size;
const add = (list: string[] | undefined, name: string) => {
  if (list && !list.includes(name)) list.push(name);
};

/** Repos and things whose name has these words; a stream is also found by the name it has in one environment. */
export function searchMap(repos: readonly MappedRepo[], things: readonly Shared[], words: string): { repos: MappedRepo[]; things: Shared[] } {
  const plain = (s: string) => s.toLowerCase().replace(/\{[^}]*\}/g, "").replace(/[-_.](dev|qa|staging|prod|production)\b/g, "").replace(/[-_./: ]+/g, " ").trim();
  const q = plain(words);
  if (q === "") return { repos: [...repos], things: [] };
  return { repos: repos.filter((r) => plain(`${r.name} ${r.summary}`).includes(q)), things: things.filter((t) => plain(t.name).includes(q)) };
}

/** "twitter" for "demo-twitter": nearly every repo starts with it. */
export const shortName = (repo: string): string => repo.replace(/^demo-/, "");

/** What a repo does, short enough for its box: the first sentence, without "Daily Databricks job that". */
export function shortAbout(summary: string): string {
  const [first = "", second = ""] = summary.split(/(?<=[.!?])\s/);
  const said = first.length < 30 ? `${first} ${second}`.trim() : (/^(?:[\w-]+ ){1,6}?that (?=\w)(.+)$/.exec(first)?.[1] ?? first);
  return (said.charAt(0).toUpperCase() + said.slice(1)).replace(/\.$/, "");
}

/** Things that belong together ("the reddit tables"), so the picture has thirty of them and not a hundred and fifty. */
export interface Bundle {
  /** `all:table/reddit`; not the id of a thing. */
  id: string;
  kind: string;
  name: string;
  things: Shared[];
  /** Who writes or reads at least one of them. */
  writers: string[];
  readers: string[];
}
export const isBundle = (id: string): boolean => id.startsWith("all:");

/** `reddit` for `demo-bronze-{env}.reddit.comments`; a `public` schema says nothing, so its database is named too. */
const plainName = (name: string) => name.replace(/[-_.]?\{[^}]*\}/g, "");
function family({ kind, name }: Shared): string {
  const parts = plainName(name).split(kind === "API" ? "/" : ".");
  if (kind === "API") return parts[0]!;
  if (kind !== "table" && kind !== "collection") return plainName(name);
  return parts.length < 2 ? parts[0]! : parts.at(-2) === "public" ? parts.slice(0, -1).join(".") : parts.at(-2)!;
}
const firstWord = (t: Shared) => plainName(t.name).split(".").at(-1)!.split("_")[0]!;
/** What all of them begin with, whole words only: "community" for "community_reddit" and "community_on_asset". */
function begin(names: readonly string[]): string {
  const words = names.map((n) => n.split("_"));
  const same = words[0]!.filter((_, i, all) => words.every((w) => w.slice(0, i + 1).join() === all.slice(0, i + 1).join()));
  return same.join("_");
}
const union = (lists: readonly string[][]) => [...new Set(lists.flat())].sort();
const by = <T>(list: readonly T[], key: (t: T) => string) => {
  const out = new Map<string, T[]>();
  for (const t of list) out.set(key(t), [...(out.get(key(t)) ?? []), t]);
  return out;
};

/** Tables of one schema and calls of one API go together, unless different repos write them: then those with the same first word do. */
export function bundlesOf(things: readonly Shared[]): Bundle[] {
  const made: Bundle[] = [];
  const add = (kind: string, name: string, list: Shared[]) => {
    const one = kind === "API" || (list.length > 1 && name === family(list[0]!)) ? name : [...(name === plainName(list[0]!.name) ? [] : [family(list[0]!)]), begin(list.map((t) => plainName(t.name).split(".").at(-1)!))].join(".");
    made.push({ id: `all:${kind}/${name}`, kind, name: kind === "API" ? shortName(one) : one, things: list, writers: union(list.map((t) => t.writers)), readers: union(list.map((t) => t.readers)) });
  };
  for (const [key, list] of by([...things].sort((a, b) => a.name.localeCompare(b.name)), (t) => `${t.kind}/${family(t)}`)) {
    const kind = list[0]!.kind;
    const name = key.slice(kind.length + 1);
    const written = list.filter((t) => t.writers.length > 0);
    if (written.length === 0 || written[0]!.writers.some((w) => written.every((t) => t.writers.includes(w)))) add(kind, name, list);
    else for (const [word, some] of by(list, firstWord)) add(kind, `${name}.${word}`, some);
  }
  // The same repos write them and nobody else reads the smaller one: one line says it for both.
  const out: Bundle[] = [];
  for (const b of made.sort((x, y) => y.readers.length - x.readers.length || x.id.localeCompare(y.id))) {
    const into = b.writers.length < 2 ? undefined : out.find((o) => o.kind === b.kind && o.writers.join() === b.writers.join() && b.readers.every((r) => o.readers.includes(r)));
    if (!into) out.push(b);
    else {
      into.things.push(...b.things);
      into.name += `, ${b.name}`;
    }
  }
  return out;
}

export type Way = "writes" | "reads" | "both";
/** A repo and a bundle it uses. */
export interface Tie {
  id: string;
  repo: string;
  bundle: string;
  way: Way;
}
export const tieId = (repo: string, bundle: string): string => `${repo}|${bundle}`;

/** A repo that only reads back what it wrote is a writer, as long as somebody else reads it. */
export const tiesOf = (bundles: readonly Bundle[]): Tie[] =>
  bundles.flatMap((b) =>
    union([b.writers, b.readers]).map((repo): Tie => {
      const [writes, reads] = [b.writers.includes(repo), b.readers.includes(repo)];
      const back = b.things.every((t) => !t.readers.includes(repo) || t.writers.includes(repo)) && b.readers.some((r) => !b.writers.includes(r));
      return { id: tieId(repo, b.id), repo, bundle: b.id, way: !writes ? "reads" : !reads || back ? "writes" : "both" };
    }),
  );

export interface Lit {
  repos: Set<string>;
  /** With the things in it that count. */
  bundles: Map<string, Set<string>>;
  ties: Map<string, Way>;
}
export type Focus = { repo: string } | { bundle: string; repo?: string | null } | { thing: string };

/** What stays bright when something is picked. For a repo: what goes from it to another one or comes from one, and by which way. */
export function litBy(focus: Focus, bundles: readonly Bundle[]): Lit {
  const lit: Lit = { repos: new Set(), bundles: new Map(), ties: new Map() };
  const tie = (repo: string, bundle: string, thing: string, way: Way) => {
    const id = tieId(repo, bundle);
    const now = lit.ties.get(id);
    lit.ties.set(id, now === undefined || now === way ? way : "both");
    lit.repos.add(repo);
    lit.bundles.set(bundle, (lit.bundles.get(bundle) ?? new Set()).add(thing));
  };
  if (!("bundle" in focus) && "repo" in focus) {
    const me = focus.repo;
    lit.repos.add(me);
    for (const b of bundles)
      for (const t of b.things) {
        const [to, from] = [t.writers.includes(me) ? t.readers.filter((r) => r !== me) : [], t.readers.includes(me) ? t.writers.filter((w) => w !== me) : []];
        if (to.length > 0) tie(me, b.id, t.id, "writes");
        if (from.length > 0) tie(me, b.id, t.id, "reads");
        // It uses this too, but nothing goes from repo to repo here.
        if (to.length + from.length === 0 && t.writers.length === 0 && t.readers.includes(me)) tie(me, b.id, t.id, "reads");
        for (const r of to) tie(r, b.id, t.id, "reads");
        for (const w of from) tie(w, b.id, t.id, "writes");
      }
    return lit;
  }
  for (const b of bundles) {
    if ("bundle" in focus && focus.bundle !== b.id) continue;
    const things = "thing" in focus ? b.things.filter((t) => t.id === focus.thing) : b.things;
    const only = "bundle" in focus ? (focus.repo ?? null) : null;
    for (const t of things) {
      for (const w of t.writers) if (only === null || w === only) tie(w, b.id, t.id, "writes");
      for (const r of t.readers) if (only === null || r === only) tie(r, b.id, t.id, "reads");
    }
  }
  return lit;
}

/** "streams"; "file stores" for "files". */
export function kindText(kind: string, n: number): string {
  if (kind === "API") return n === 1 ? "API" : "APIs";
  if (kind === "files") return n === 1 ? "file store" : "file stores";
  return n === 1 || kind === "config" ? kind : `${kind}s`;
}
/** "9 tables", "API, 4 calls". */
export const sizeText = (b: Pick<Bundle, "kind" | "things">): string => (b.things.length === 1 ? kindText(b.kind, 1) : b.kind === "API" ? `API, ${b.things.length} calls` : `${b.things.length} ${kindText(b.kind, b.things.length)}`);
