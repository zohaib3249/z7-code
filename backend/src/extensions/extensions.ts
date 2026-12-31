import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import type { ExtensionFound, ExtensionKind, ExtensionList, ExtensionParts, ExtensionRow, ExtensionUse } from "../../../shared/extensions.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { entriesOf, unpackInto } from "../workspace/archives.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { readParts } from "./parts.ts";

export const OPEN_VSX = "https://open-vsx.org";
const ID = /^[a-z0-9][\w-]*\.[a-z0-9][\w-]*$/i;
/** The light kind is far below this. */
const MAX_LOAD = 25 * 1024 * 1024;
const MAX_UNPACKED = 100 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const LOAD_MS = 120_000;
const CATEGORY: Record<ExtensionKind, string> = { themes: "Themes", icons: "Themes", snippets: "Snippets", languages: "Programming Languages" };
const NOTHING: ExtensionUse = { dark: null, light: null, icons: null };

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const away = () => new AppError("internal", "Open VSX, where extensions come from, does not answer. Check your internet, then try again.");

/** Extensions the user added. Of each one file is kept, with its data; what it came in is thrown away. */
export class Extensions {
  private readonly folder: string;
  private readonly from: string;
  private readonly changes: Pick<Changes, "tell">;
  private rows: Map<string, ExtensionRow> | null = null;
  /** One after the other. */
  private last: Promise<unknown> = Promise.resolve();

  constructor({ folder, from = OPEN_VSX, changes }: { folder: string; from?: string; changes: Pick<Changes, "tell"> }) {
    this.folder = folder;
    this.from = from;
    this.changes = changes;
  }

  private file = (id: string): string => join(this.folder, `${id.toLowerCase()}.json`);
  private all(): Map<string, ExtensionRow> {
    if (this.rows) return this.rows;
    const rows = new Map<string, ExtensionRow>();
    let files: string[] = [];
    try {
      files = readdirSync(this.folder);
    } catch {
      // None was added yet.
    }
    for (const name of files) {
      if (!name.endsWith(".json") || !ID.test(name.slice(0, -5))) continue;
      try {
        const { row } = JSON.parse(readFileSync(join(this.folder, name), "utf8")) as ExtensionParts;
        rows.set(row.id.toLowerCase(), row);
      } catch (err) {
        console.error(`the extension ${name} could not be read`, err);
      }
    }
    return (this.rows = rows);
  }
  private use(): ExtensionUse {
    try {
      const kept = JSON.parse(readFileSync(join(this.folder, "use"), "utf8")) as Raw;
      return { dark: str(kept.dark) || null, light: str(kept.light) || null, icons: str(kept.icons) || null };
    } catch {
      return NOTHING;
    }
  }

  list(): ExtensionList {
    const extensions = [...this.all().values()].sort((a, b) => a.title.localeCompare(b.title));
    const has = (id: string | null, of: (e: ExtensionRow) => { id: string }[]) => (id !== null && extensions.some((e) => of(e).some((x) => x.id === id)) ? id : null);
    const use = this.use();
    return { extensions, use: { dark: has(use.dark, (e) => e.themes.filter((t) => t.dark)), light: has(use.light, (e) => e.themes.filter((t) => !t.dark)), icons: has(use.icons, (e) => e.icons) } };
  }
  setUse(patch: Partial<ExtensionUse>): ExtensionList {
    const { extensions, use } = this.list();
    const next = { ...use };
    for (const key of ["dark", "light", "icons"] as const) {
      const id = patch[key];
      if (id === undefined) continue;
      const there = extensions.some((e) => (key === "icons" ? e.icons : e.themes.filter((t) => t.dark === (key === "dark"))).some((x) => x.id === id));
      if (id !== null && !there) throw new AppError("not_found", "This look is no longer there. Pick another one.");
      next[key] = id;
    }
    mkdirSync(this.folder, { recursive: true });
    writeFileSync(join(this.folder, "use"), JSON.stringify(next));
    this.changes.tell("extensions");
    return this.list();
  }
  /** The kept file, for the page. Null = there is none. */
  parts(id: string): string | null {
    if (!ID.test(id)) return null;
    try {
      return readFileSync(this.file(id), "utf8");
    } catch {
      return null;
    }
  }

  private async ask(path: string): Promise<Raw | null> {
    const r = await fetch(this.from + path, { headers: { accept: "application/json", "user-agent": "vscode-extension-reader" }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => Promise.reject(away()));
    if (r.status === 404) return null;
    if (!r.ok) throw away();
    return (await r.json().catch(() => Promise.reject(away()))) as Raw;
  }
  private found = (e: Raw): ExtensionFound => {
    const id = `${str(e.namespace)}.${str(e.name)}`;
    return { id, title: str(e.displayName) || str(e.name), about: str(e.description).slice(0, 400), version: str(e.version), downloads: Number(e.downloadCount) || 0, verified: e.verified === true, here: this.all().has(id.toLowerCase()) };
  };
  async search(text: string, kind: ExtensionKind): Promise<{ found: ExtensionFound[] }> {
    // Icon sets and colours share a shelf there, with programs that bring a theme along.
    const typed = text.trim().slice(0, 100);
    const words = kind === "icons" && !/icon/i.test(typed) ? `${typed} icons`.trim() : kind === "themes" && typed === "" ? "theme" : typed;
    const q = new URLSearchParams({ ...(words ? { query: words } : {}), category: CATEGORY[kind], size: "24", sortBy: words ? "relevance" : "downloadCount", sortOrder: "desc" });
    const read = await this.ask(`/api/-/search?${q}`);
    const all = Array.isArray(read?.extensions) ? (read.extensions as Raw[]) : [];
    return { found: all.filter((e) => e.deprecated !== true).map(this.found).filter((e) => ID.test(e.id)) };
  }
  private async one(id: string): Promise<{ raw: Raw; found: ExtensionFound }> {
    if (!ID.test(id)) throw new AppError("bad_request", "Write it as “publisher.name”, like “dracula-theme.theme-dracula”.");
    const [space, name] = id.split(".") as [string, string];
    const raw = await this.ask(`/api/${space}/${name}`);
    if (!raw) throw new AppError("not_found", `There is no extension “${id}” on Open VSX. Search for it by another word.`);
    return { raw, found: this.found(raw) };
  }
  look = async (id: string): Promise<ExtensionFound> => (await this.one(id)).found;

  add(id: string): Promise<ExtensionList> {
    const next = this.last.then(() => this.bring(id));
    this.last = next.catch(() => {});
    return next;
  }
  private async bring(asked: string): Promise<ExtensionList> {
    const { raw, found } = await this.one(asked);
    const files = (raw.files ?? {}) as Raw;
    const [bytes, said] = await Promise.all([this.load(str(files.download)), str(files.sha256) ? this.load(str(files.sha256)) : null]);
    const sum = said?.toString("utf8").trim().split(/\s/)[0];
    if (sum && createHash("sha256").update(bytes).digest("hex") !== sum.toLowerCase()) throw new AppError("internal", "The download is damaged. Try again.");
    mkdirSync(this.folder, { recursive: true });
    const work = mkdtempSync(join(this.folder, "coming-"));
    try {
      const packed = join(work, "extension.zip");
      writeFileSync(packed, bytes);
      if ((await entriesOf(packed)).bytes > MAX_UNPACKED) throw tooBig();
      const into = join(work, "out");
      mkdirSync(into);
      await unpackInto(packed, into);
      const parts = readParts(join(into, "extension"), found.id);
      parts.row.sizeBytes = Buffer.byteLength(JSON.stringify(parts));
      const half = join(work, randomUUID());
      writeFileSync(half, JSON.stringify(parts));
      renameSync(half, this.file(found.id));
      this.all().set(found.id.toLowerCase(), parts.row);
      const first = (dark: boolean) => parts.themes.find((t) => t.dark === dark)?.id;
      return this.setUse({ dark: first(true), light: first(false), icons: parts.icons[0]?.id });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  private async load(url: string): Promise<Buffer> {
    if (!url.startsWith(`${this.from}/`)) throw away();
    const r = await fetch(url, { headers: { "user-agent": "vscode-extension-reader" }, signal: AbortSignal.timeout(LOAD_MS) }).catch(() => Promise.reject(away()));
    if (!r.ok || !r.body) throw away();
    if (Number(r.headers.get("content-length")) > MAX_LOAD) {
      void r.body.cancel().catch(() => {});
      throw tooBig();
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const part of r.body) {
        if ((size += part.length) > MAX_LOAD) throw tooBig();
        parts.push(part);
      }
    } catch (err) {
      throw err instanceof AppError ? err : away();
    }
    return Buffer.concat(parts);
  }

  remove(id: string): ExtensionList {
    if (!ID.test(id) || !this.all().has(id.toLowerCase())) throw new AppError("not_found", "This extension is not here any more.");
    rmSync(this.file(id), { force: true });
    this.all().delete(id.toLowerCase());
    this.changes.tell("extensions");
    return this.list();
  }
}
const tooBig = () => new AppError("bad_request", "This extension is too big. Only light ones can be added: colours, icons, snippets and languages.");

const KINDS = Object.keys(CATEGORY);
export function registerExtensionMethods(methods: MethodRegistry, extensions: Extensions): void {
  const unclear = () => new AppError("bad_request", "Something is missing in this request. Reload the page and try again.");
  const given = (params: unknown): Raw => (typeof params === "object" && params !== null ? (params as Raw) : {});
  const text = (v: unknown): string => {
    if (typeof v !== "string" || v.length > 300) throw unclear();
    return v.trim();
  };
  const idOf = (params: unknown) => text(given(params).id);
  methods.register("extensions.list", () => extensions.list());
  methods.register("extensions.search", (params) => {
    const { text: words, kind } = given(params);
    if (!KINDS.includes(kind as string)) throw unclear();
    return extensions.search(text(words), kind as ExtensionKind);
  });
  methods.register("extensions.look", (params) => extensions.look(idOf(params)));
  methods.register("extensions.add", (params) => extensions.add(idOf(params)));
  methods.register("extensions.remove", (params) => extensions.remove(idOf(params)));
  methods.register("extensions.use", (params) => {
    const all = given(params);
    const patch: Partial<ExtensionUse> = {};
    for (const key of ["dark", "light", "icons"] as const) if (all[key] !== undefined) patch[key] = all[key] === null ? null : text(all[key]);
    return extensions.setUse(patch);
  });
}
export function registerExtensionRoute(app: Hono, extensions: Extensions): void {
  app.get("/api/extension/:id", (c) => {
    const parts = extensions.parts(c.req.param("id"));
    if (parts === null) return c.text("This extension is not here any more.", 404);
    return c.body(parts, 200, { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "private, no-cache" });
  });
}
