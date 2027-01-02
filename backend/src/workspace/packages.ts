import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Project } from "../chats/types.ts";
import { git } from "../git/git.ts";
import { innerRepos } from "../git/inner.ts";
import type { Closes } from "../guardrails/rules.ts";
import { exec } from "../lib/exec.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { isLocked } from "../lib/lock.ts";
import { lockOf } from "../preview/command.ts";
import { bringSettings, type Brought } from "./settingFiles.ts";

// A copy of a repo works with the packages that are installed in the user's own folder, so nothing is installed twice.
// Python: `.venv` here is a folder of links to what is in the user's, so it is ignored by git like a real one and only
// links go when it is deleted. Nothing of an agent can write through them (`closedFor`). Before an install of an
// agent, or when the two can't share, it becomes one of its own. In the user's own terminal it stays shared: one environment, set up once. Node: always one of its own, as bundlers don't follow links well.
// "One of its own" is a clone: on a Mac's disk it takes no room until something in it changes.

const NAMES = new Set([".venv", "venv"]);
/** How far down a Python environment is looked for. */
const DEPTH = 4;
const NOT_IN = new Set(["node_modules", "dist", "build"]);
/** What says which Python packages a repo needs. */
const NEEDS = ["requirements*.txt", "requirements*.in", "requirements/*.txt", "pyproject.toml", "uv.lock", "poetry.lock", "Pipfile", "Pipfile.lock", "setup.py", "setup.cfg", ".python-version"].map((n) => `:(glob)**/${n}`);
/** Commands that write into the environment. `uv run` puts it in order first. */
const INSTALLS = /\bpip[\d.]*\s+(-\S+\s+)*(install|uninstall)\b|\bpip-sync\b|\buv\s+(-\S+\s+)*(sync|run|add|remove|pip|venv)\b|\bpoetry\s+(-\S+\s+)*(install|add|remove|update|sync)\b|\bpipenv\s+(install|sync|update|uninstall)\b|\bpdm\s+(install|add|sync|update|remove)\b|\bensurepip\b|\beasy_install\b|\bsetup\.py\s+(develop|install)\b|-m\s+venv\b|\bvirtualenv\b/;
/** The lock can't be told about a path with these. */
const NOT_FOR_THE_LOCK = /["\[\]{}()!\\]/;

/** For Claude, in a copy whose repo has Python packages in the user's folder. */
/** So it doesn't make one of its own; the rest is said with the command that installs something. */
export const PACKAGES_LINE = "The Python environment in this copy of the repo is there already: don't make a new one.";
export const INSTALLS_PYTHON = /\b(pip3?|uv|poetry|pipenv|conda)\b.*\b(install|add|sync|update|remove|uninstall)\b|\b(python3?\s+-m\s+venv|virtualenv|uv\s+venv)\b/;
export const PACKAGES_TEXT = `The Python environment in this copy of the repo is there already; don't make a new one. It may be the user's own, shared: then only looking is possible. Before an install (pip, uv, poetry …) the app gives this copy one of its own, as long as the install is a command by itself and not inside a script or a Makefile. If a script fails because it can't write there, run its install by itself first. If this branch asks for other packages than the ones that are there, install them the usual way.`;

/** On top of the user's terminal: what is ready to run in it, and what is shared. */
export function readyText(root: string): string {
  const venvs = venvsIn(root);
  const version = (rel: string) => /^version(?:_info)?\s*=\s*([\d.]+)/m.exec(readFileSync(join(root, rel, "pyvenv.cfg"), "utf8"))?.[1];
  const python = (rel: string) => {
    try {
      return `Python${version(rel) === undefined ? "" : ` ${version(rel)}`} (${rel})`;
    } catch {
      return `Python (${rel})`;
    }
  };
  const ready = [...venvs.slice(0, 3).map(python), ...(venvs.length > 3 ? [`${venvs.length - 3} more`] : []), ...(isFolder(join(root, "node_modules", ".bin")) ? ["the programs in node_modules"] : [])];
  const shared = [...new Set(venvs.flatMap((rel) => sharedFrom(join(root, rel)) ?? []))];
  const lines = [ready.length === 0 ? "" : `Ready to run here: ${ready.join(", ")}.`, shared.length === 0 ? "" : `Python packages are shared with ${shared.join(" and ")}: what you install here is there in all your chats.`].filter(Boolean);
  return lines.map((l) => `\x1b[2m${l.replace(/[\x00-\x1f\x7f]/g, "")}\x1b[0m\r\n`).join("");
}

export class Packages {
  private readonly lock = new KeyedLock();
  /** Copies whose node_modules were looked after since the app started. */
  private readonly looked = new Map<string, { over: AbortController; done: Promise<void> }>();
  /** Keeps which folders of a copy take no room of their own. */
  private readonly keep: (copy: string, paths: string[]) => void;

  /** What a copy got of the user's settings files. */
  private readonly settings: { of(copy: string): Brought; keep(copy: string, brought: Brought): void };

  constructor(keep: (copy: string, paths: string[]) => void = () => {}, settings: Packages["settings"] = { of: () => ({}), keep: () => {} }) {
    this.keep = keep;
    this.settings = settings;
  }

  /** Repos inside a copy → that copy. What is half done is kept beside it, or it would show among the changes. */
  private readonly outer = new Map<string, string>();

  /** From each of these folders (`setupFolders`), what the ones before it don't have. */
  async bringAll(from: readonly string[], copy: string, isNew: boolean, withFiles = true): Promise<string[]> {
    const notes: string[] = [];
    for (const [i, folder] of from.entries()) notes.push(...(await this.bring(folder, copy, isNew && i === 0, from.slice(0, i), withFiles)));
    return [...new Set(notes)];
  }

  /** Before each answer in a copy, for the repo and the repos inside it that have their code there. */
  async bring(from: string, copy: string, isNew: boolean, first: readonly string[] = [], /** `.env` and the like too. */ withFiles = true): Promise<string[]> {
    const inner = await innerRepos(from);
    const notes = await this.bringTo(from, copy, isNew, inner, first, withFiles);
    for (const rel of inner) {
      const to = join(copy, rel);
      if (!existsSync(join(to, ".git"))) continue;
      this.outer.set(to, copy);
      notes.push(...(await this.bringTo(join(from, rel), to, isNew, inner.filter((r) => r.startsWith(`${rel}/`)).map((r) => r.slice(rel.length + 1)), first.map((f) => join(f, rel)), withFiles)));
    }
    return [...new Set(notes)];
  }

  /** Python is ready when this is done, Node comes beside; `before` waits for it. The result is for the user. */
  private async bringTo(from: string, copy: string, isNew: boolean, inner: readonly string[], first: readonly string[], withFiles: boolean): Promise<string[]> {
    const notes: string[] = [];
    if (withFiles) await this.bringSettings(from, copy, first).catch((err: unknown) => console.error(`the settings files could not be brought to ${copy}`, err));
    try {
      notes.push(...(await this.lock.run(copy, () => this.bringPython(from, copy, inner, first))));
    } catch (err) {
      console.error(`the Python packages could not be brought to ${copy}`, err);
    }
    // It was made again: what came before went with it.
    if (isNew) for (const key of this.looked.keys()) if (key.split("\0")[0] === copy) this.looked.delete(key);
    const key = `${copy}\0${from}`;
    if (!this.looked.has(key)) {
      const over = new AbortController();
      // One after the other: the second folder only gives what the first did not.
      const before = this.lookedIn(copy).map((l) => l.done);
      const found = Promise.all(before).then(() => nodeFolders(from, copy)).catch(() => []);
      const done = found
        .then(async (all) => {
          for (const at of all) if (at.same) this.kept(copy, await bringNode(copy, from, at.path, { strict: true, signal: over.signal, ignoredOnly: true, beside: this.besideOf(copy) }));
        })
        .catch((err: unknown) => console.error(`the packages could not be brought to ${copy}`, err));
      this.looked.set(key, { over, done });
      if (isNew && (await found).some((f) => !f.same)) notes.push("This branch needs other packages than the ones installed in your folder, so they are not there yet. They are installed when the work needs them.");
    }
    return notes;
  }

  /** Before a command of an agent: its packages are there, and an install goes into an environment of its own. */
  async before(copy: string, command: string): Promise<void> {
    await this.ready(copy);
    if (INSTALLS.test(command)) await this.lock.run(copy, () => this.ownAll(copy));
  }

  private async ownAll(copy: string): Promise<void> {
    for (const rel of venvsIn(copy)) {
      const from = sharedFrom(join(copy, rel));
      if (from !== null) await this.own(from, copy, rel);
    }
  }

  /** The `.env` files of the user's folder that git leaves out. */
  bringSettings(from: string, copy: string, first: readonly string[] = []): Promise<void> {
    return this.lock.run(copy, async () => {
      const before = this.settings.of(copy);
      const now = await bringSettings(from, copy, before, halfOf(this.besideOf(copy)), false, null, first);
      if (JSON.stringify(now) !== JSON.stringify(before)) this.settings.keep(copy, now);
    });
  }

  /** What is still on its way is there. */
  async ready(copy: string): Promise<void> {
    await Promise.all(this.partsOf(copy).flatMap((p) => this.lookedIn(p)).map((l) => l.done));
  }

  /** One for each folder something came from. */
  private lookedIn(part: string): { over: AbortController; done: Promise<void> }[] {
    return [...this.looked].flatMap(([key, l]) => (key.split("\0")[0] === part ? [l] : []));
  }
  private besideOf(copy: string): string {
    return this.outer.get(copy) ?? copy;
  }
  private partsOf(copy: string): string[] {
    return [copy, ...[...this.outer].flatMap(([part, outer]) => (outer === copy ? [part] : []))];
  }

  /** The folder goes away. */
  async stop(copy: string): Promise<void> {
    const parts = this.partsOf(copy);
    for (const l of parts.flatMap((p) => this.lookedIn(p))) l.over.abort();
    await this.ready(copy);
    for (const p of parts) {
      for (const key of [...this.looked.keys()]) if (key.split("\0")[0] === p) this.looked.delete(key);
      this.outer.delete(p);
    }
  }

  private async bringPython(from: string, copy: string, inner: readonly string[], first: readonly string[]): Promise<string[]> {
    const notes: string[] = [];
    // Those of the repos inside are brought with them.
    const theirs = venvsIn(from).filter((rel) => !inner.some((i) => rel.startsWith(`${i}/`)));
    for (const rel of venvsIn(copy)) {
      // Its source is gone, so it leads nowhere.
      const source = sharedFrom(join(copy, rel));
      if (source !== null && !isFolder(source)) await rm(join(copy, rel), { recursive: true, force: true });
    }
    for (const rel of theirs) {
      const [source, to] = [join(from, rel), join(copy, rel)];
      const there = lstatSync(to, { throwIfNoEntry: false });
      const shared = there?.isDirectory() === true && sharedFrom(to) !== null;
      if ((there && !shared) || !isFolder(dirname(to))) continue;
      // It has the one of another folder.
      if (first.some((f) => existsSync(join(f, rel))) || (shared && first.length === 0 && !isSame(sharedFrom(to)!, source))) continue;
      const same = await sameNeeds(from, copy, dirname(rel), theirs.filter((r) => r !== rel).map(dirname));
      if (same && canShare(source) && !isTiedTo(source, from)) {
        if (!shared) link(source, to, this.besideOf(copy));
        this.kept(copy, [rel]);
        continue;
      }
      if (!(await this.own(source, copy, rel, from))) {
        // Better none than the wrong ones.
        if (shared) await rm(to, { recursive: true, force: true });
        continue;
      }
      if (!same) notes.push("This branch needs other Python packages than the ones installed in your folder. The chat has its own set of them now, which begins with yours; what is missing is installed when the work needs it. Your folder stays as it is.");
    }
    return notes;
  }

  /** The copy gets an environment of its own that begins as the user's. False = it could not be made. */
  private async own(source: string, copy: string, rel: string, from = rootOf(source, rel)): Promise<boolean> {
    const to = join(copy, rel);
    const made = await cloneTo(realpathSync(source), this.besideOf(copy), async (at) => {
      moveVenv(at, [source, realpathSync(source)], to, [from, realpathSync(from)], copy);
      if (!existsSync(join(at, ".gitignore"))) writeFileSync(join(at, ".gitignore"), "*\n");
      // Only links, or nothing.
      if (lstatSync(to, { throwIfNoEntry: false })) await rm(to, { recursive: true, force: true });
      renameSync(at, to);
    });
    if (made) this.kept(copy, [rel]);
    return made;
  }

  /** These came from the user's folder, so they take no room of their own. */
  kept(copy: string, paths: string[]): void {
    if (paths.length > 0) this.keep(copy, paths);
  }
}

// ---------- Python ----------

/** Python environments in a repo's folder, by their path in it. */
export function venvsIn(root: string): string[] {
  const out: string[] = [];
  const look = (at: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(root, at), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(at, e.name);
      if (NAMES.has(e.name)) {
        // Inside one whose source is gone nothing can be followed, but it is one all the same.
        if (lstatSync(join(root, path, "pyvenv.cfg"), { throwIfNoEntry: false })) out.push(path);
      } else if (e.isDirectory() && depth < DEPTH && !e.name.startsWith(".") && !NOT_IN.has(e.name)) look(path, depth + 1);
    }
  };
  look("", 0);
  return out;
}

/** What an agent in a copy may only read: the environments of the user's own folder. */
export const closedFor = (from: string): Closes[] => venvsIn(from).map((rel) => realpathSync(join(from, rel))).filter((p) => !NOT_FOR_THE_LOCK.test(p)).map((path) => ({ how: "change", path }));

/** Where the links of a shared environment lead. Null = it is not shared. */
export function sharedFrom(venv: string): string | null {
  const at = join(venv, "lib");
  return lstatSync(venv, { throwIfNoEntry: false })?.isDirectory() && lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ? dirname(readlinkSync(at)) : null;
}

/** Only where the lock keeps agents from writing in it. It leaves `site-packages` open unless the path itself says venv. */
function canShare(source: string): boolean {
  const real = realpathSync(source);
  return isLocked() && real.includes("venv") && !NOT_FOR_THE_LOCK.test(real);
}

function link(source: string, to: string, copy: string): void {
  const at = halfOf(copy);
  mkdirSync(at);
  // First of all: git must see nothing of it.
  writeFileSync(join(at, ".gitignore"), "*\n");
  for (const name of readdirSync(source)) if (name !== ".gitignore") symlinkSync(join(source, name), join(at, name));
  renameSync(at, to);
}

const rootOf = (venv: string, rel: string) => venv.slice(0, -rel.length - 1);

/** The files that say what is needed, for the part of the repo this environment is for. */
async function sameNeeds(from: string, copy: string, folder: string, others: readonly string[]): Promise<boolean> {
  const under = (path: string, at: string) => at === "." || path.startsWith(`${at}/`);
  const [a, b] = await Promise.all(
    [from, copy].map(async (root) => {
      const r = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", "--", ...NEEDS]);
      if (r.code !== 0) return null;
      const mine = r.stdout.split("\0").filter((p) => p !== "" && isFile(join(root, p)) && (under(p, folder) || under(folder, dirname(p))) && !others.some((o) => o !== "." && o !== folder && !under(folder, o) && under(p, o)));
      return mine.sort().map((p) => `${p} ${createHash("sha256").update(readFileSync(join(root, p))).digest("hex")}`).join("\n");
    }),
  );
  return a !== null && a === b;
}

/** Small files that name folders: the repo's own code, installed so that changes in it count at once. */
function pathFiles(venv: string): string[] {
  const out: string[] = [];
  for (const lib of ["lib", "lib64"]) {
    for (const python of names(join(venv, lib))) {
      // Windows has Lib\site-packages, without a folder for the version.
      const site = python === "site-packages" ? join(venv, lib, python) : join(venv, lib, python, "site-packages");
      for (const name of names(site)) {
        if (/\.(pth|egg-link)$|^__editable__/.test(name)) out.push(join(site, name));
        else if (name.endsWith(".dist-info")) out.push(join(site, name, "direct_url.json"));
      }
    }
  }
  return out.filter((f) => isFile(f) && statSync(f).size < 1024 * 1024);
}

/** The repo itself is installed in it: shared, it would run the user's code in place of the copy's. */
export function isTiedTo(venv: string, root: string): boolean {
  const { find } = swapper([...[venv, realpathSync(venv)].map((p): [string, string] => [p, ""]), ...[root, realpathSync(root)].map((p): [string, string] => [p, "repo"])]);
  return pathFiles(venv).some((f) => !f.endsWith("direct_url.json") && find(readFileSync(f, "utf8")).includes("repo"));
}

/** An environment knows by heart where it is. This one was made in `venvs[0]` and will be in `to`. */
export function moveVenv(at: string, venvs: string[], to: string, roots: string[], copy: string): void {
  const { swap } = swapper([...venvs.map((v): [string, string] => [v, to]), ...roots.map((r): [string, string] => [r, copy])]);
  // Windows keeps them in Scripts.
  const programs = ["bin", "Scripts"].flatMap((d) => names(join(at, d)).map((n) => join(at, d, n))).filter((f) => isFile(f) && !lstatSync(f).isSymbolicLink() && statSync(f).size < 1024 * 1024);
  for (const file of [join(at, "pyvenv.cfg"), ...programs, ...pathFiles(at)]) {
    if (!isFile(file)) continue;
    if (/\.exe$/i.test(file)) {
      const moved = movedLauncher(readFileSync(file), swap);
      if (moved !== null) writeFileSync(file, moved);
      continue;
    }
    const before = readFileSync(file, "utf8");
    if (before.includes("\0")) continue;
    let after = swap(before);
    // A first line can't hold a path with a space.
    const first = /^#!(.* .*\/bin\/python[\d.]*)\n/.exec(after);
    if (first?.[1]!.startsWith(to)) after = after.replace(first[0], () => `#!/bin/sh\n'''exec' "${first[1]}" "$0" "$@"\n' '''\n`);
    if (after !== before) writeFileSync(file, after);
  }
}

/**
 * A program pip made on Windows (pip.exe) is a small launcher, then the line of the Python it runs with (`#!C:\\…\\python.exe`),
 * then a zip. The launcher finds that line back from the end of the zip, so it may get longer or shorter. Null = nothing to change.
 */
export function movedLauncher(bytes: Buffer, swap: (text: string) => string): Buffer | null {
  const mark = Buffer.from("\nPK\x03\x04", "latin1");
  for (let at = bytes.indexOf(mark); at > 0; at = bytes.indexOf(mark, at + 1)) {
    const start = bytes.lastIndexOf(Buffer.from("#!", "latin1"), at);
    if (start < 0 || bytes.subarray(start, at).includes(0x0a) || at - start > 4096) continue;
    const zip = at + 1;
    const line = bytes.subarray(start, zip).toString("utf8");
    const after = swap(line);
    return after === line ? null : Buffer.concat([bytes.subarray(0, start), Buffer.from(after, "utf8"), bytes.subarray(zip)]);
  }
  return null;
}

/** Exchanges whole paths, each once, the longest first; also as they stand in an address (`file:///a%20b`). */
function swapper(pairs: [string, string][]): { swap(text: string): string; find(text: string): string[] } {
  const all = new Map(pairs.flatMap(([a, b]): [string, string][] => [[encodeURI(a), encodeURI(b)], [a, b]]));
  const pattern = new RegExp(`(${[...all.keys()].sort((a, b) => b.length - a.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w.-])`, "g");
  return { swap: (text) => text.replace(pattern, (p) => all.get(p)!), find: (text) => [...text.matchAll(pattern)].map((m) => all.get(m[0])!) };
}

// ---------- Node ----------

/** The folders of a repo whose packages are installed together, and whether this copy needs the same ones. */
async function nodeFolders(from: string, copy: string): Promise<{ path: string; same: boolean }[]> {
  const folders = new Set<string>();
  for (const path of await packageFolders(from)) {
    const at = join(copy, dirname(path));
    if (existsSync(join(at, "package.json"))) folders.add(lockOf(copy, at).folder);
  }
  return [...folders].filter((at) => existsSync(join(at, "package.json")) && (!existsSync(join(at, "node_modules")) || isCutOff(copy, at))).map((path) => ({ path, same: sameLock(copy, from, path) }));
}

/**
 * The packages of `at`, a folder in `root`, as they are installed in `from`: also those of the parts of the repo that
 * are installed with it. `strict` = only when it needs the same ones. Gives back what it brought.
 */
export async function bringNode(root: string, from: string, at: string, { strict, signal, ignoredOnly = false, beside = root }: { strict: boolean; signal: AbortSignal; ignoredOnly?: boolean; /** The copy that `root` lies in. */ beside?: string }): Promise<string[]> {
  const rel = relative(root, at);
  const source = join(from, rel);
  if (!existsSync(join(at, "package.json")) || !isFolder(join(source, "node_modules")) || isCutOff(from, source)) return [];
  const half = ignoredOnly && existsSync(join(at, "node_modules")) && isCutOff(root, at);
  if (existsSync(join(at, "node_modules")) && !half) return [];
  // Other packages than these are worse than none.
  if (strict && !sameLock(root, from, at)) return [];
  if (half) {
    const old = halfOf(beside);
    renameSync(join(at, "node_modules"), old);
    await rm(old, { recursive: true, force: true, maxRetries: 3 });
  }
  const mine = lockOf(root, at).folder;
  const brought: string[] = [];
  for (const path of await packageFolders(source)) {
    const to = join(at, path);
    if (existsSync(to) || !isFolder(dirname(to)) || lockOf(root, dirname(to)).folder !== mine) continue;
    if (ignoredOnly && (await git(root, ["check-ignore", "-q", "--", `${join(rel, path)}/`])).code !== 0) continue;
    const made = await cloneTo(
      join(source, path),
      beside,
      async (clone) => {
        // What another copy of the page kept for itself.
        for (const cache of [".vite", ".cache"]) await rm(join(clone, cache), { recursive: true, force: true });
        renameSync(clone, to);
      },
      { signal, anyDisk: !ignoredOnly },
    );
    if (signal.aborted) return brought;
    if (made) brought.push(join(rel, path));
  }
  return brought;
}

/** npm writes this file last of all. Without it an install stopped halfway: files are missing, or end in the middle. */
export function isCutOff(root: string, folder: string): boolean {
  const lock = lockOf(root, folder);
  const at = join(lock.folder, "node_modules");
  if (lock.file !== "package-lock.json" || !isFolder(at) || lstatSync(at).isSymbolicLink() || existsSync(join(at, ".package-lock.json"))) return false;
  // npm before version 7 never wrote it, and one that runs now has not come to it.
  const version = /"lockfileVersion"\s*:\s*(\d+)/.exec(readFileSync(join(lock.folder, lock.file), "utf8"))?.[1];
  return Number(version) >= 2 && Date.now() - statSync(at).mtimeMs > INSTALLING_MS;
}
const INSTALLING_MS = 15 * 60_000;

export function sameLock(root: string, from: string, folder: string): boolean {
  const { file } = lockOf(root, folder);
  const at = relative(root, folder);
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const name = file ?? "package.json";
  const mine = read(join(folder, name));
  return mine !== null && mine === read(join(from, at, name));
}

/** `node_modules` here and in the parts of the repo that have their own. */
async function packageFolders(root: string): Promise<string[]> {
  const r = await git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { maxBytes: 64 * 1024 * 1024 });
  const found = r.stdout.split("\0").filter((p) => /(^|\/)node_modules\/$/.test(p) && p.split("node_modules/").length === 2).map((p) => p.slice(0, -1));
  return found.length > 0 || !isFolder(join(root, "node_modules")) ? found : ["node_modules"];
}

// ---------- the small parts ----------

/** What a clone that was cut off left beside the copies. */
export const halfOf = (root: string) => join(dirname(root), `.clone-${randomUUID()}`);
export const isHalfClone = (name: string): boolean => /^\.clone-[0-9a-f-]{36}$/.test(name);

/** Made beside `root` and put in its place by `then`, so nobody ever sees half of it. False = it could not be made. */
async function cloneTo(source: string, root: string, then: (at: string) => Promise<void>, { signal, anyDisk = false }: { signal?: AbortSignal; anyDisk?: boolean } = {}): Promise<boolean> {
  const beside = dirname(root);
  // On another disk it would be a full copy.
  if (!anyDisk && statSync(source).dev !== statSync(beside).dev) return false;
  const at = halfOf(root);
  try {
    // On a Mac's disk this takes no room. Windows has no `cp`: Node copies it, links as links.
    const copied = process.platform === "win32" ? await copyAll(source, at) : (await exec("cp", process.platform === "darwin" ? ["-cRp", source, at] : ["-Rp", "--reflink=auto", source, at], { timeoutMs: null, ...(signal === undefined ? {} : { signal }) })).code === 0;
    if (!copied || signal?.aborted) return false;
    await then(at);
    return true;
  } finally {
    await rm(at, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** What `cp -Rp` does, for Windows. False = it could not be copied. */
async function copyAll(source: string, to: string): Promise<boolean> {
  try {
    await cp(source, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    return true;
  } catch (err) {
    console.error(`${source} could not be copied`, err);
    return false;
  }
}

/** The folders a copy of this repo is set up from: the user's own, then the one they picked for what is not there. */
export const setupFolders = (project: Pick<Project, "rootPath" | "setupFrom">): string[] => [project.rootPath, ...(project.setupFrom !== null && isFolder(project.setupFrom) ? [project.setupFrom] : [])];

const isSame = (a: string, b: string) => a === b || realpathSync(a) === realpathSync(b);
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
function names(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
