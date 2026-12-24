import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { AppError } from "../lib/errors.ts";

/** Longer files are not rules or instructions any more. */
export const MAX_FILE_BYTES = 200_000;

/** `message` is for the user. */
export class UnreadableFile extends Error {}

/** The text of a file, or null when it isn't there. Throws `UnreadableFile`. */
export function readText(path: string): string | null {
  let bytes: Buffer;
  try {
    const found = statSync(path);
    if (!found.isFile()) throw new UnreadableFile("This is not a file.");
    if (found.size > MAX_FILE_BYTES) throw new UnreadableFile(`This file is too long (${Math.round(found.size / 1000)} KB). Keep it under ${MAX_FILE_BYTES / 1000} KB.`);
    bytes = readFileSync(path);
  } catch (err) {
    if (err instanceof UnreadableFile) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw new UnreadableFile("This file can't be opened. Check that you are allowed to read it.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new UnreadableFile("This file is not plain text (UTF-8). Save it as UTF-8 in your editor.");
  }
}

export const versionOf = (...texts: string[]): string => {
  const hash = createHash("sha256");
  for (const t of texts) hash.update(String(t.length)).update("\0").update(t);
  return hash.digest("hex").slice(0, 32);
};

/** Names in a folder that isn't there: none. */
export function namesIn(folder: string, kind: "folders" | "files"): string[] {
  try {
    return readdirSync(folder)
      .filter((name) => !name.startsWith(".") && (kind === "folders" ? isFolder(join(folder, name)) : statSync(join(folder, name), { throwIfNoEntry: false })?.isFile()))
      .sort();
  } catch {
    return [];
  }
}
/** Markdown files in a folder and those below it, each as its parts. Links to folders are left out: they could go in a circle. */
export function pagesBelow(folder: string, deep = 5): string[][] {
  return [...namesIn(folder, "files").filter((n) => n.endsWith(".md")).map((n) => [n]), ...(deep === 0 ? [] : namesIn(folder, "folders").filter((n) => !lstatSync(join(folder, n)).isSymbolicLink()).flatMap((n) => pagesBelow(join(folder, n), deep - 1).map((p) => [n, ...p])))];
}
export const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

const OUTSIDE = "This name would leave its folder. Pick a simple name.";

/** The full path of `parts` below `root`, following links. Refused when it ends up somewhere else. */
export function pathInside(root: string, parts: readonly string[]): string {
  if (parts.length === 0 || parts.some((p) => p === "" || p === "." || p === ".." || /[/\\\0]/.test(p))) throw new AppError("bad_request", OUTSIDE);
  if (!existsSync(root)) throw new AppError("not_found", `The folder ${root} is not there. Put it back, or change it in Settings.`);
  const top = realpathSync(root);
  let at = top;
  for (const part of parts) {
    at = join(at, part);
    const found = lstatSync(at, { throwIfNoEntry: false });
    if (!found) continue;
    if (found.isSymbolicLink()) {
      try {
        at = realpathSync(at);
      } catch {
        throw new AppError("bad_request", `${at} is a link that leads nowhere. Remove it first.`);
      }
    }
    if (at !== top && !at.startsWith(top + sep)) throw new AppError("bad_request", OUTSIDE);
  }
  return at;
}

/** Whole or not at all: a crash never leaves half a file. */
export function writeText(path: string, text: string): void {
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new AppError("bad_request", `This text is too long. Keep it under ${MAX_FILE_BYTES / 1000} KB.`);
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID().slice(0, 8)}.tmp`);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, text, { mode: statSync(path, { throwIfNoEntry: false })?.mode ?? 0o644 });
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOSPC") throw new AppError("internal", "The disk is full, so nothing was saved. Free some space and save again.");
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new AppError("bad_request", `You are not allowed to write ${path}. Nothing was saved.`);
    throw err;
  }
}

const SECRET_TEXT: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bATATT[A-Za-z0-9_=-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/<${[]{4,}@/i,
  /\b(password|passwd|secret|token|api[_-]?key)\b\s*[:=]\s*["']?(?=[^\s"']*\d)(?!<|\$|\{)[^\s"']{8,}/i,
];

/** The first line that looks like it holds a password or key, or null. */
export function secretLine(text: string): number | null {
  const at = text.split("\n").findIndex((line) => SECRET_TEXT.some((re) => re.test(line)));
  return at < 0 ? null : at + 1;
}
export const secretNote = (text: string, file: string): string | null => {
  const line = secretLine(text);
  return line === null ? null : `Line ${line} of ${file} looks like it holds a password or key. Take it out: everyone who has these files can read it, and it is sent to Claude.`;
};
