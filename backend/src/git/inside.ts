import { createHash } from "node:crypto";
import type { CopyStay } from "../../../shared/work.ts";
import { OLD_REFS } from "../lib/oldName.ts";
import { type Brought, isTheirs } from "../workspace/settingFiles.ts";
import { git } from "./git.ts";

const SHOWN_FILES = 8;
export const PACKAGES = ["node_modules", ".venv", "venv"];
/** Files git leaves out that come back by themselves: packages, caches, what a build makes. All others may be somebody's work. */
const COMES_BACK = new Set([...PACKAGES, "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".ipynb_checkpoints", ".tox", ".nox", ".eggs", ".hypothesis", ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".vite", ".cache", ".parcel-cache", ".angular", ".expo", ".gradle", ".pnpm-store", "dist", "build", "out", "target", "coverage", ".coverage", "htmlcov", ".nyc_output", "test-results", "playwright-report", "storybook-static", ".DS_Store", ".eslintcache", "next-env.d.ts"]);
const COMES_BACK_ENDING = /\.(pyc|pyo|tsbuildinfo|egg-info|log|swp)$/;

export interface Inside {
  stays: CopyStay[];
  /** Tells whether what would be lost is still the same. Empty = nothing. */
  seen: string;
  /** Folders with packages in it. */
  packages: string[];
}

/** What is in a copy and nowhere else. What git can't tell counts as something to keep. */
export async function inside({ path, own, base, remote, merged, brought, inner = [], alone = false }: { path: string; /** Repos in it, by their path: each is looked at by itself. */ inner?: readonly string[]; /** Its commits are kept in this folder and go with it. */ alone?: boolean; /** The user's own folder. */ own: string; base: string | null; remote: string | null; /** The last commit a merged pull request had. */ merged: string | null; brought: Brought }): Promise<Inside> {
  const ask = (args: string[]) => git(path, args, { timeoutMs: 60_000, maxBytes: 64 * 1024 * 1024 });
  const count = async (not: string[]) => {
    const r = await ask(["rev-list", "--count", "HEAD", ...(not.length > 0 ? ["--not", ...not] : [])]);
    return r.code === 0 ? Number(r.stdout.trim()) : null;
  };
  const isHere = merged !== null && (await ask(["cat-file", "-e", `${merged}^{commit}`])).code === 0;
  // `--branches=main` would only find what is below main/.
  const isBase = base !== null && (await ask(["rev-parse", "--verify", "-q", `refs/heads/${base}`])).code === 0;
  const elsewhere = [...(remote === null ? [] : [`--remotes=${remote}`]), ...(isBase ? [`refs/heads/${base}`] : []), ...(isHere ? [merged] : [])];
  const except = inner.length === 0 ? [] : ["--", ".", ...inner.map((rel) => `:(exclude,literal)${rel}`)];
  const [status, left, head, ahead, loose] = await Promise.all([
    ask(["status", "--porcelain", "-z", "--no-renames", ...except]),
    ask(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
    ask(["symbolic-ref", "--quiet", "HEAD"]),
    count(elsewhere),
    // With all its branches, tags and what was put aside.
    alone ? ask(["rev-list", "--count", "HEAD", "--exclude=refs/z7/*", `--exclude=${OLD_REFS}/*`, "--all", "--not", "--remotes"]).then((r) => (r.code === 0 ? Number(r.stdout.trim()) : null)) : count(["--branches", "--remotes", ...(isHere ? [merged] : [])]),
  ]);
  const names = (text: string) => text.split("\0").filter(Boolean);
  const changed = names(status.stdout).map((l) => l.slice(3));
  const ignored = names(left.stdout);
  const only = ignored.filter((p) => !inner.includes(p.replace(/\/$/, "")) && !comesBack(p) && !isTheirs(path, own, p, brought));
  const lost = loose ?? 0;
  // Fetched as a submodule it is on no branch from the start.
  const isWhole = head.code === 0 || (alone && lost === 0 && changed.length === 0);
  const stays: CopyStay[] = [];
  if (changed.length > 0) stays.push({ what: "changes", count: changed.length, files: changed.slice(0, SHOWN_FILES) });
  if (ahead !== null && ahead > lost) stays.push({ what: "commits", count: ahead - lost });
  if (lost > 0) stays.push({ what: "loose", count: lost });
  if (only.length > 0) stays.push({ what: "own", count: only.length, files: only.slice(0, SHOWN_FILES) });
  if (!isWhole) stays.push({ what: "halfway" });
  if (status.code !== 0 || left.code !== 0 || ahead === null || loose === null) stays.push({ what: "unknown" });
  const parts = [...changed.map((p) => `c ${p}`), ...only.map((p) => `o ${p}`), ...(lost > 0 ? [`l ${lost}`] : []), ...stays.filter((s) => s.what === "halfway" || s.what === "unknown").map((s) => s.what)];
  return { stays, seen: parts.length === 0 ? "" : createHash("sha256").update(parts.join("\n")).digest("hex"), packages: ignored.filter((p) => PACKAGES.includes(p.split("/").at(-2) ?? "") && p.endsWith("/")).map((p) => p.slice(0, -1)) };
}

export const comesBack = (path: string) => path.split("/").some((part) => COMES_BACK.has(part) || COMES_BACK_ENDING.test(part));

/** One answer for a copy and the repos in it. `hidden` = files in it that no git looks after. */
export function together(top: Inside, parts: readonly (Inside & { rel: string })[], hidden: readonly string[] = []): Inside {
  if (parts.length === 0 && hidden.length === 0) return top;
  const stays: CopyStay[] = top.stays.map((s) => ({ ...s }));
  const add = (s: CopyStay) => {
    const same = stays.find((x) => x.what === s.what);
    if (!same) stays.push(s);
    else if ("count" in same && "count" in s) same.count += s.count;
    if (same && "files" in same && "files" in s) same.files = [...same.files, ...s.files].slice(0, SHOWN_FILES);
  };
  for (const { rel, stays: all } of parts) for (const s of all) add("files" in s ? { ...s, files: s.files.map((f) => `${rel}/${f}`) } : s);
  if (hidden.length > 0) add({ what: "own", count: hidden.length, files: hidden.slice(0, SHOWN_FILES) });
  const seen = [top.seen, ...parts.map((p) => p.seen && `${p.rel} ${p.seen}`), ...hidden].filter(Boolean);
  return { stays, seen: seen.length === 0 ? "" : createHash("sha256").update(seen.join("\n")).digest("hex"), packages: [...top.packages, ...parts.flatMap((p) => p.packages.map((f) => `${p.rel}/${f}`))] };
}
