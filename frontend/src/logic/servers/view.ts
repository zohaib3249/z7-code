import { type AgentAccess, type Cluster, type ClusterRow, FIELD, isNear, type RemoteFile, type SavedCommand, type SavedHost, type SavedKey, type Server, type ServerFields } from "../../../../shared/servers.ts";

/** What the page shows, read from its address. */
export type Place = { at: "none" } | { at: "server"; id: string } | { at: "cluster"; context: string } | { at: "docker" } | { at: "new" } | { at: "local" } | { at: "commands" } | { at: "history" };
export function readPlace([first, second]: readonly string[]): Place {
  if (first === "on" && second) return { at: "server", id: second };
  if (first === "cluster" && second) return { at: "cluster", context: second };
  return first === "docker" || first === "new" || first === "local" || first === "commands" || first === "history" ? { at: first } : { at: "none" };
}
const withQuery = (path: string, q: Record<string, string | null | undefined>) => {
  const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]));
  return s.size === 0 ? path : `${path}?${s}`;
};
export const serverHref = (id: string, q: { tab?: ServerTab | undefined; path?: string | null } = {}) => withQuery(`/servers/on/${encodeURIComponent(id)}`, { tab: q.tab === "overview" ? null : q.tab, path: q.path });
export const clusterHref = (context: string, q: { ns?: string | null; kind?: string; open?: string | null } = {}) => withQuery(`/servers/cluster/${encodeURIComponent(context)}`, { ns: q.ns, kind: q.kind === "overview" ? null : q.kind, open: q.open });

export const SERVER_TABS = { overview: "Overview", apps: "Apps and services", ports: "Ports", docker: "Docker", files: "Files", terminal: "Terminal", commands: "Commands" } as const;
export type ServerTab = keyof typeof SERVER_TABS;
export const readTab = (q: URLSearchParams): ServerTab => {
  const t = q.get("tab");
  return t !== null && t in SERVER_TABS ? (t as ServerTab) : "overview";
};

export const addressOf = ({ fields: f }: Pick<Server, "fields">) => `${f.user === "" ? "" : `${f.user}@`}${f.host}${f.port === 22 ? "" : `:${f.port}`}`;
const { compare: byName } = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Names with numbers in them: 2 before 10. */
export const { compare: natural } = new Intl.Collator("en", { numeric: true });
function grouped<T>(all: readonly T[], nameOf: (t: T) => string): { name: string; all: T[] }[] {
  const by = new Map<string, T[]>();
  for (const t of all) by.set(nameOf(t), [...(by.get(nameOf(t)) ?? []), t]);
  return [...by].map(([name, all]) => ({ name, all })).sort((a, b) => Number(a.name === "") - Number(b.name === "") || byName(a.name, b.name));
}
/** By their label; those without one come last. */
export const serverGroups = (servers: readonly Server[]) => grouped([...servers].sort((a, b) => byName(a.fields.name, b.fields.name)), (s) => s.fields.group);
/** By account and region. */
export const clusterGroups = (clusters: readonly Cluster[]) => grouped([...clusters].sort((a, b) => byName(a.name, b.name)), (c) => [c.account && `AWS ${c.account}`, c.region].filter(Boolean).join(", "));

export const MAY = { no: "Not at all", look: "Only look", ask: "Look, and ask me before changes", all: "Everything" } as const;
/** For the button: what agents may do there now. */
export function agentsText(a: AgentAccess, now: number): string {
  if (a.may === "no") return "Let agents use this";
  const left = a.until === null ? null : Math.max(1, Math.round((Date.parse(a.until) - now) / 60_000));
  return `Agents: ${{ look: "only look", ask: "ask before changes", all: "everything" }[a.may]}${left === null ? "" : `, ${left} min left`}${a.chat === null ? "" : ", one chat"}`;
}

// ---------- a new one ----------

/** The saved key a path means: it may be written with or without ~. */
export const keyAt = (keys: readonly SavedKey[], path: string | null): SavedKey | undefined => (path === null ? undefined : keys.find((k) => k.path === path || (k.path.startsWith("~/") && /^\/(Users|home)\/[^/]+$/.test(path.slice(0, 1 - k.path.length)) && path.endsWith(k.path.slice(1)))));
/** What ssh would try by itself, else the one that is used most. */
export const usualKey = (keys: readonly SavedKey[]): string | null => (keys.find((k) => /^id_(ed25519|ecdsa|rsa)$/.test(k.name)) ?? keys[0])?.path ?? null;
/** One from the settings of ssh, as the form is filled in with it. */
export function fromSaved(h: SavedHost, keys: readonly SavedKey[]): Partial<ServerFields> {
  const key = keyAt(keys, h.key)?.path ?? h.key ?? (isNear(h.host) ? usualKey(keys) : null);
  if (h.special || h.user === "" || key === null) return { name: h.name, host: h.name, port: 22, user: "", signIn: "computer", key: null };
  return { name: h.name, host: h.host, port: h.port, user: h.user, signIn: "key", key };
}

// ---------- numbers ----------

/** "43 days", "5 h 12 min". */
export function longText(seconds: number): string {
  const [d, h, m] = [Math.floor(seconds / 86_400), Math.floor(seconds / 3_600) % 24, Math.floor(seconds / 60) % 60];
  if (d >= 3) return `${d} days`;
  if (d > 0) return `${d} ${d === 1 ? "day" : "days"}${h > 0 ? ` ${h} h` : ""}`;
  if (h > 0) return `${h} h${m > 0 ? ` ${m} min` : ""}`;
  return m > 0 ? `${m} min` : `${Math.floor(seconds)} s`;
}
export const agoText = (at: string | null, now: number): string => (at === null ? "" : longText(Math.max(0, (now - Date.parse(at)) / 1_000)).split(" ").slice(0, 2).join(" "));
/** Memory is counted in 1024. */
export function memoryText(bytes: number): string {
  for (const [unit, size] of [["GB", 1024 ** 3], ["MB", 1024 ** 2], ["KB", 1024]] as const) if (bytes >= size) return `${bytes / size >= 100 || unit === "KB" ? Math.round(bytes / size) : Number((bytes / size).toFixed(1))} ${unit}`;
  return `${bytes} B`;
}
export const percent = (part: number, whole: number): number => (whole <= 0 ? 0 : Math.min(100, Math.round((part / whole) * 100)));
/** Thousandths of a core. */
export const coresText = (milli: number): string => (milli >= 1_000 ? `${Number((milli / 1_000).toFixed(1))} cores` : `${milli} m`);

// ---------- files ----------

export const parentOf = (path: string): string => path.replace(/\/[^/]+\/?$/, "") || "/";
export const inFolder = (folder: string, name: string): string => (folder === "/" ? `/${name}` : `${folder}/${name}`);
export const nameOf = (path: string): string => path.split("/").at(-1) || "/";
/** Each folder on the way, to go back to. */
export function crumbs(path: string): { name: string; path: string }[] {
  const parts = path.split("/").filter(Boolean);
  return [{ name: "/", path: "/" }, ...parts.map((name, i) => ({ name, path: `/${parts.slice(0, i + 1).join("/")}` }))];
}
/** 0o644 → "rw-r--r--" */
export const rightsText = (mode: number): string => [6, 3, 0].map((n) => "rwx".split("").map((c, i) => ((mode >> n) & (4 >> i) ? c : "-")).join("")).join("");
export const isFolder = (f: RemoteFile): boolean => f.kind === "folder" || (f.kind === "link" && f.to === "folder");
export type FileSort = "name" | "size" | "at";
export function filesShown(files: readonly RemoteFile[], { find, hidden, by, down }: { find: string; hidden: boolean; by: FileSort; down: boolean }): RemoteFile[] {
  const asked = find.trim().toLowerCase();
  const sign = down ? -1 : 1;
  return files
    .filter((f) => (hidden || asked.startsWith(".") || !f.name.startsWith(".")) && f.name.toLowerCase().includes(asked))
    .sort((a, b) => Number(isFolder(b)) - Number(isFolder(a)) || (by === "name" ? 0 : sign * (a[by] - b[by])) || (by === "name" ? sign : 1) * byName(a.name, b.name));
}

// ---------- commands ----------

/** What is asked before it runs, each once. */
export const fieldsOf = (command: string): string[] => [...new Set([...command.matchAll(FIELD)].map((m) => m[1]!))];
/** What is typed is one word for the shell, whatever is in it. */
export const shellWord = (text: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
export const filled = (command: string, values: Readonly<Record<string, string>>): string => command.replace(FIELD, (all, name: string) => (values[name] === undefined ? all : shellWord(values[name])));

/** Those that are saved for everywhere, or for this place. */
export const offeredAt = (all: readonly SavedCommand[], place: string): SavedCommand[] => all.filter((c) => c.servers === null || c.servers.includes(place));

// ---------- docker ----------

/** "3000 → 80", "443 inside". */
export const portText = (p: { here: number | null; inside: number }): string => (p.here === null ? `${p.inside} inside` : p.here === p.inside ? String(p.here) : `${p.here} → ${p.inside}`);

// ---------- the list ----------

/** Which parts of the list are folded up, as kept from the last time. */
export function readFolded(kept: string | null): string[] {
  try {
    const all: unknown = JSON.parse(kept ?? "[]");
    return Array.isArray(all) ? all.filter((n) => typeof n === "string") : [];
  } catch {
    return [];
  }
}

// ---------- clusters ----------

export interface ClusterTab {
  context: string;
  /** Null = all namespaces. */
  namespace: string | null;
}
const sameTab = (a: ClusterTab, b: ClusterTab) => a.context === b.context && a.namespace === b.namespace;
export const withTab = (tabs: readonly ClusterTab[], tab: ClusterTab): ClusterTab[] => (tabs.some((t) => sameTab(t, tab)) ? [...tabs] : [...tabs, tab].slice(-20));
/** And which one is looked at then. */
export function withoutTab(tabs: readonly ClusterTab[], tab: ClusterTab): { tabs: ClusterTab[]; next: ClusterTab | null } {
  const at = tabs.findIndex((t) => sameTab(t, tab));
  const left = tabs.filter((_, i) => i !== at);
  return { tabs: left, next: left[Math.min(Math.max(at, 0), left.length - 1)] ?? null };
}
export function readTabs(kept: string | null): ClusterTab[] {
  try {
    const all: unknown = JSON.parse(kept ?? "[]");
    return Array.isArray(all) ? all.flatMap((t: Partial<ClusterTab> | null) => (typeof t?.context === "string" && (t.namespace === null || typeof t.namespace === "string") ? [{ context: t.context, namespace: t.namespace }] : [])) : [];
  } catch {
    return [];
  }
}

/** "app=web": a label. Else every word has to be somewhere in the row. */
export function rowsShown(rows: readonly ClusterRow[], { find, state, node }: { find: string; state: string; node: string }): ClusterRow[] {
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const labels = words.filter((w) => w.includes("="));
  const rest = words.filter((w) => !w.includes("="));
  if (words.length === 0 && state === "" && node === "") return [...rows];
  return rows.filter((r) => {
    if ((state !== "" && r.state !== state) || (node !== "" && r.node !== node)) return false;
    if (labels.some((l) => !Object.entries(r.labels).some(([k, v]) => `${k}=${v}`.toLowerCase().includes(l)))) return false;
    if (rest.length === 0) return true;
    const text = [r.name, r.namespace, r.state, ...r.cells].join(" ").toLowerCase();
    return rest.every((w) => text.includes(w));
  });
}
/** One thing in the address: "pod/shop/web-1", or "node//ip-10-0-0-1". */
export const thingText = (t: { type: string; namespace: string | null; name: string }): string => [t.type, t.namespace ?? "", t.name].join("/");
export function readThing(text: string | null): { type: string; namespace: string | null; name: string } | null {
  const [type, namespace, ...name] = (text ?? "").split("/");
  return type && name.length > 0 && name.join("/") !== "" ? { type, namespace: namespace || null, name: name.join("/") } : null;
}

/** A line of `kubectl logs` for reading: "[pod/web-1/app] 2026-01-02T03:04:05.6Z hello" → "web-1  03:04:05  hello", in the time of this computer. */
export const podLine = (line: string): string =>
  line.replace(/^(?:\[pod\/([^/\]]+)\/[^\]]+\] )?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))? ?/, (_, pod: string | undefined, at: string | undefined) => [pod, at && new Date(at).toLocaleTimeString("en-GB")].filter(Boolean).map((t) => `${t}  `).join(""));
