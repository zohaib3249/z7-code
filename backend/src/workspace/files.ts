import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import type { Hono } from "hono";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ArchiveEntry, FileHit, FileRow, FileView, FolderView } from "../../../shared/work.ts";
import { imageType } from "../chats/attachments.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Copy } from "../git/branches.ts";
import { git } from "../git/git.ts";
import { innerOf, innerRepos, under } from "../git/inner.ts";
import { NO_SECRETS } from "../git/snapshots.ts";
import { AppError } from "../lib/errors.ts";
import { Together } from "../lib/together.ts";
import { isPlainFolder } from "../lib/folders.ts";
import { isSecretPath } from "../tools/guards.ts";
import { entriesOf, readEntry } from "./archives.ts";

const MAX_ROWS = 2000;
const MAX_TEXT = 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_HITS = 100;
const MAX_HIT_TEXT = 300;
/** In the list below an `@name`. */
const MOST_NAMED = 20;

type Found = { state: "ready"; root: string } | { state: "none" | "missing" };

/** Looking through the files of a chat's folder. It only reads. */
export class ChatFiles {
  private readonly store: ChatStore;
  private readonly copyAt: (path: string) => Copy | null;

  constructor(store: ChatStore, copyAt: (path: string) => Copy | null) {
    this.store = store;
    this.copyAt = copyAt;
  }

  async list(threadId: string, path: string, ignored: boolean, max = MAX_ROWS): Promise<FolderView> {
    const found = this.root(threadId);
    if (found.state !== "ready") return { state: found.state, rows: [], hidden: 0, more: 0 };
    const at = this.locate(found.root, path);
    if (at === null || at === "outside" || !at.stat.isDirectory()) throw new AppError("not_found", "This folder is no longer there.");
    // Without git's word on it, everything is shown.
    const known = await namesIn(at.real, join(found.root, innerOf(found.root, at.real)));
    const rows: FileRow[] = [];
    let hidden = 0;
    for (const entry of readdirSync(at.real, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const own = path === "" ? entry.name : `${path}/${entry.name}`;
      const isLink = entry.isSymbolicLink();
      const folder = entry.isDirectory() || (isLink && this.isFolderInside(found.root, own));
      const row: FileRow = { name: entry.name, path: own, kind: folder ? "folder" : "file", ignored: known !== null && !known.has(entry.name) && !(folder && existsSync(join(at.real, entry.name, ".git"))), secret: isSecretPath(own) };
      if (row.ignored && !ignored && !row.secret) hidden += 1;
      else rows.push(row);
    }
    rows.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "en", { numeric: true }) : a.kind === "folder" ? -1 : 1));
    return { state: "ready", rows: rows.slice(0, max), hidden, more: Math.max(0, rows.length - max) };
  }

  read(threadId: string, path: string): FileView {
    const found = this.root(threadId);
    if (found.state !== "ready") return { state: "gone", sizeBytes: 0 };
    const at = this.locate(found.root, path);
    if (at === null) return { state: "gone", sizeBytes: 0 };
    // The `.env` of the user's own folder, linked into a copy.
    if (at === "outside") return { state: isSecretPath(path) ? "secret" : "outside", sizeBytes: 0 };
    const sizeBytes = at.stat.size;
    if (at.stat.isDirectory()) return { state: "folder", sizeBytes: 0 };
    if (isSecretPath(path) || isSecretPath(at.real)) return { state: "secret", sizeBytes };
    // A pipe or a device would never end.
    if (!at.stat.isFile()) return { state: "binary", version: "", sizeBytes: 0 };
    const bytes = readStart(at.real, MAX_TEXT);
    if (bytes === null) return { state: "gone", sizeBytes: 0 };
    const version = createHash("sha256").update(bytes).update(`${at.stat.size} ${at.stat.mtimeMs}`).digest("hex").slice(0, 24);
    if (imageType(bytes) !== null && sizeBytes <= MAX_IMAGE) return { state: "image", url: `/api/chat-file?${new URLSearchParams({ chat: threadId, path, v: version }).toString()}`, version, sizeBytes };
    const text = decode(bytes, sizeBytes > bytes.length);
    if (text === null) return { state: "binary", version, sizeBytes };
    return { state: "text", ...text, version, sizeBytes, cut: sizeBytes > bytes.length };
  }

  image(threadId: string, path: string): { type: string; bytes: Buffer } | null {
    if (this.read(threadId, path).state !== "image") return null;
    const found = this.root(threadId);
    const at = found.state === "ready" ? this.locate(found.root, path) : null;
    const bytes = at === null || at === "outside" ? null : readStart(at.real, MAX_IMAGE);
    const type = bytes && imageType(bytes);
    return bytes && type ? { bytes, type } : null;
  }

  /** Any file but one with secrets, where it really is. Null = there is none to give. */
  raw(threadId: string, path: string): { real: string; sizeBytes: number } | null {
    const found = this.root(threadId);
    const at = found.state === "ready" ? this.locate(found.root, path) : null;
    if (at === null || at === "outside" || !at.stat.isFile() || isSecretPath(path) || isSecretPath(at.real)) return null;
    return { real: at.real, sizeBytes: at.stat.size };
  }

  async archive(threadId: string, path: string): Promise<{ entries: ArchiveEntry[]; more: number }> {
    const at = this.raw(threadId, path);
    if (at === null) throw new AppError("not_found", "This file is no longer there.");
    const { entries, more } = await entriesOf(at.real);
    return { entries, more };
  }

  async search(threadId: string, query: string, where: "name" | "text"): Promise<{ hits: FileHit[]; more: boolean }> {
    const found = this.root(threadId);
    const words = query.trim();
    if (found.state !== "ready" || words === "") return { hits: [], more: false };
    return where === "name" ? this.byName(found.root, words) : this.inText(found.root, query);
  }

  async find(of: { threadId: string } | { projectId: string }, query: string): Promise<{ found: { path: string; folder: boolean }[] }> {
    const root = this.lookIn(of);
    if (root === null) return { found: [] };
    const files = await filesOfAll(root);
    const folders = new Set<string>();
    for (const path of files) for (let at = dirname(path); at !== "." && !folders.has(at); at = dirname(at)) folders.add(at);
    const all = [...[...folders].map((path) => ({ path, folder: true })), ...files.map((path) => ({ path, folder: false }))];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = words.length === 0 ? all.filter((f) => !f.path.includes("/")).map((f) => ({ ...f, score: 0 })) : all.flatMap((f) => {
      const score = scoreOf(f.path.toLowerCase(), words);
      return score === null ? [] : [{ ...f, score }];
    });
    scored.sort((a, b) => a.score - b.score || (words.length === 0 ? Number(b.folder) - Number(a.folder) : a.path.length - b.path.length) || a.path.localeCompare(b.path, "en"));
    const found: { path: string; folder: boolean }[] = [];
    for (const { path, folder } of scored) {
      if (found.length === MOST_NAMED) break;
      if (existsSync(join(root, path))) found.push({ path, folder });
    }
    return { found };
  }

  /** A chat whose own copy is not made yet has the same files as its repo. */
  private lookIn(of: { threadId: string } | { projectId: string }): string | null {
    if ("threadId" in of) {
      const found = this.root(of.threadId);
      if (found.state === "ready") return found.root;
    }
    const projectId = "threadId" in of ? this.store.getThread(of.threadId)!.projectId : of.projectId;
    const path = projectId === WITHOUT_REPO ? null : this.store.getProject(projectId)?.rootPath;
    return path && existsSync(path) ? realpathSync(path) : null;
  }

  private async byName(root: string, query: string): Promise<{ hits: FileHit[]; more: boolean }> {
    const all = await filesOfAll(root);
    const words = query.toLowerCase().split(/\s+/);
    const scored: { path: string; score: number }[] = [];
    for (const path of all) {
      const score = scoreOf(path.toLowerCase(), words);
      if (score !== null) scored.push({ path, score });
    }
    scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
    // Deleted files are still in git's list.
    const hits: FileHit[] = [];
    let i = 0;
    for (; i < scored.length && hits.length < MAX_HITS; i++) if (existsSync(join(root, scored[i]!.path))) hits.push({ path: scored[i]!.path, line: null, text: null });
    return { hits, more: i < scored.length };
  }

  private async inText(root: string, query: string): Promise<{ hits: FileHit[]; more: boolean }> {
    const inner = await innerRepos(root);
    const all = await Promise.all(["", ...inner].map(async (rel) => {
      const { hits, more } = await this.inTextOf(join(root, rel), query);
      return { hits: rel === "" ? hits : hits.map((h) => ({ ...h, path: under(rel, h.path) })), more };
    }));
    const hits = all.flatMap((a) => a.hits);
    return { hits: hits.slice(0, MAX_HITS), more: hits.length > MAX_HITS || all.some((a) => a.more) };
  }

  private async inTextOf(root: string, query: string): Promise<{ hits: FileHit[]; more: boolean }> {
    const [first = ""] = query.split("\n");
    const r = await git(root, ["grep", "-n", "-I", "-z", "-F", "--no-color", ...(isPlainFolder(root) ? ["--no-index", "--exclude-standard"] : ["--untracked"]), ...(/[A-Z]/.test(first) ? [] : ["-i"]), "-e", first, "--", ".", ...NO_SECRETS], { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 });
    if (r.timedOut) throw new AppError("busy", "The search took too long. Try a longer or rarer word.");
    const hits: FileHit[] = [];
    let more = r.code === null;
    for (const row of r.stdout.split("\n")) {
      const [path, line, ...rest] = row.split("\0");
      if (path === undefined || line === undefined || rest.length === 0 || isSecretPath(path)) continue;
      if (hits.length >= MAX_HITS) {
        more = true;
        break;
      }
      const text = rest.join("\0");
      const at = text.toLowerCase().indexOf(first.toLowerCase());
      const from = Math.max(0, at - 80);
      hits.push({ path, line: Number(line), text: `${from > 0 ? "…" : ""}${text.slice(from, from + MAX_HIT_TEXT).trim()}` });
    }
    return { hits, more };
  }

  /** The chat's folder, or in words why there is none. */
  folderOf(threadId: string): string {
    const found = this.root(threadId);
    if (found.state === "ready") return found.root;
    throw new AppError("conflict", found.state === "none" ? "This chat has no files yet. They come with its first message." : "The files of this chat are gone. Its folder was deleted from this computer.");
  }

  /** Its folder on the computer; null = there is none now. */
  at(threadId: string): string | null {
    const found = this.root(threadId);
    return found.state === "ready" ? found.root : null;
  }

  private root(threadId: string): Found {
    const thread = this.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const path = thread.worktreePath;
    if (path === null || (thread.workspaceKind === "new" && this.copyAt(path)?.state !== "ready")) return { state: "none" };
    return existsSync(path) ? { state: "ready", root: realpathSync(path) } : { state: "missing" };
  }

  /** Where a path really leads. Null = not there. */
  locate(root: string, path: string): { real: string; stat: Stats } | "outside" | null {
    const parts = partsOf(path);
    try {
      const real = realpathSync(join(root, ...parts));
      if (real !== root && !real.startsWith(root + sep)) return "outside";
      if (relative(root, real).split(sep).some((p) => p.toLowerCase() === ".git")) return "outside";
      return { real, stat: statSync(real) };
    } catch {
      return null;
    }
  }

  private isFolderInside(root: string, path: string): boolean {
    const at = this.locate(root, path);
    return at !== null && at !== "outside" && at.stat.isDirectory();
  }
}

const MAX_FOUND = 50_000;
/** Made by tools, and nobody looks for something in there. */
const NOT_LOOKED = new Set(["node_modules", "__pycache__", "venv", "dist", "build", "target"]);

/** Nothing says what belongs to the work, so everything but hidden folders and what tools make. Links could go in a circle. */
function filesWithoutGit(root: string): string[] {
  const out: string[] = [];
  const next = [""];
  for (let at = next.shift(); at !== undefined && out.length < MAX_FOUND; at = next.shift()) {
    let entries;
    try {
      entries = readdirSync(join(root, at), { withFileTypes: true });
    } catch {
      continue; // may not be read
    }
    for (const e of entries) {
      const path = at === "" ? e.name : `${at}/${e.name}`;
      if (e.isFile()) out.push(path);
      else if (e.isDirectory() && !e.name.startsWith(".") && !NOT_LOOKED.has(e.name)) next.push(path);
    }
  }
  return out;
}

const listings = new Together<readonly string[] | null>();
/** The first names below a folder that git knows or would take; null = git can't say. Open folders are asked for together: the list of their whole repo has them all. */
async function namesIn(folder: string, repo: string): Promise<ReadonlySet<string> | null> {
  const at = listings.waits(repo) ? repo : folder;
  const all = await listings.run(at, async () => {
    const r = await git(at, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { maxBytes: 256 * 1024 * 1024 });
    return r.code === 0 ? r.stdout.split("\0") : null;
  });
  if (all === null) return null;
  const start = at === folder ? "" : `${folder.slice(repo.length + 1)}/`;
  return new Set(all.filter((p) => p.startsWith(start)).map((p) => p.slice(start.length).split("/")[0]!));
}

const lists = new Together<readonly string[]>();
/** What git knows or would take, also in the repos inside. */
export async function filesOfAll(root: string): Promise<string[]> {
  if (isPlainFolder(root)) return filesWithoutGit(root);
  return [...(await lists.run(root, () => listAll(root)))];
}
async function listAll(root: string): Promise<string[]> {
  const inner = await innerRepos(root);
  const all = await Promise.all(["", ...inner].map(async (rel) => {
    const r = await git(join(root, rel), ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], { maxBytes: 256 * 1024 * 1024 });
    if (r.code !== 0) throw new AppError("conflict", "The list of files could not be read. Try again.");
    return r.stdout.split("\0").filter(Boolean).map((p) => under(rel, p));
  }));
  // Their folders themselves are no files.
  const folders = new Set(inner.flatMap((rel) => [rel, `${rel}/`]));
  return all.flat().filter((p) => !folders.has(p));
}

/** A path inside the folder, in its parts; git's own folder is never one. */
export function partsOf(path: string): string[] {
  const parts = path === "" ? [] : path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\0") || p.toLowerCase() === ".git")) throw new AppError("bad_request", "This is not a file of this chat.");
  return parts;
}

/** Lower is better; null = doesn't fit. The file's own name counts more than its folders. */
function scoreOf(path: string, words: readonly string[]): number | null {
  const name = basename(path);
  let score = 0;
  for (const word of words) {
    if (name === word) score += 0;
    else if (name.startsWith(word)) score += 1;
    else if (name.includes(word)) score += 2;
    else if (path.includes(word)) score += 4;
    else if (inOrder(word, name)) score += 8;
    else if (word.length > 2 && inOrder(word, dirname(path) === "." ? name : path)) score += 16;
    else return null;
  }
  return score;
}

function inOrder(word: string, text: string): boolean {
  let at = 0;
  for (const c of word) {
    at = text.indexOf(c, at) + 1;
    if (at === 0) return false;
  }
  return true;
}

export function readStart(path: string, max: number): Buffer | null {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new AppError("conflict", "This file can't be opened. Check that you are allowed to read it.");
  }
  try {
    const bytes = Buffer.alloc(Math.min(max, statSync(path).size));
    let read = 0;
    for (let n; read < bytes.length && (n = readSync(file, bytes, read, bytes.length - read, read)) > 0; ) read += n;
    return bytes.subarray(0, read);
  } finally {
    closeSync(file);
  }
}

/** Null = not text. */
function decode(bytes: Buffer, cut: boolean): { text: string; guessed: boolean } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes), guessed: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes), guessed: false };
  if (bytes.includes(0)) return null;
  try {
    // `stream` = the last letter may be cut in half.
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut }), guessed: false };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), guessed: true };
  }
}

const PLAYS: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm", ogv: "video/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac" };
const MAX_INSIDE = 60 * 1024 * 1024;

export function registerFileRoutes(app: Hono, files: ChatFiles): void {
  // The bytes of any file, for the viewers of the page and for saving a copy. Never as a page of its own: it could be anybody's.
  app.get("/api/raw-file", async (c) => {
    const [path, entry] = [c.req.query("path") ?? "", c.req.query("entry")];
    const name = basename(entry ?? path);
    const headers: Record<string, string> = {
      "content-type": PLAYS[extname(name).slice(1).toLowerCase()] ?? "application/octet-stream",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (s) => `%${s.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-cache",
    };
    try {
      const found = files.raw(c.req.query("chat") ?? "", path);
      if (!found || (entry !== undefined && isSecretPath(entry))) return c.text("This file is no longer there, or it is kept closed because it may hold passwords.", 404);
      if (entry !== undefined) return c.body(new Uint8Array(await readEntry(found.real, entry, MAX_INSIDE)), 200, headers);
      const size = found.sizeBytes;
      const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
      const from = !range || (range[1] === "" && range[2] === "") ? 0 : range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
      const to = !range || range[1] === "" || range[2] === "" ? size - 1 : Math.min(size - 1, Number(range[2]));
      if (range && (from >= size || from > to)) return c.body(null, 416, { "content-range": `bytes */${size}` });
      const all = { ...headers, "accept-ranges": "bytes", "content-length": String(size === 0 ? 0 : to - from + 1), ...(range ? { "content-range": `bytes ${from}-${to}/${size}` } : {}) };
      if (size === 0) return c.body(null, 200, all);
      return c.body(Readable.toWeb(createReadStream(found.real, { start: from, end: to })) as ReadableStream, range ? 206 : 200, all);
    } catch (err) {
      if (err instanceof AppError) return c.text(err.message, 409);
      console.error("a file could not be given to the page", err);
      return c.text("This file could not be read. Try again.", 500);
    }
  });
  app.get("/api/chat-file", (c) => {
    let found: ReturnType<ChatFiles["image"]> = null;
    try {
      found = files.image(c.req.query("chat") ?? "", c.req.query("path") ?? "");
    } catch {
      // a chat or a path that isn't there
    }
    if (!found) return c.text("This picture is no longer there.", 404);
    return c.body(new Uint8Array(found.bytes), 200, { "content-type": found.type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, no-cache" });
  });
}
