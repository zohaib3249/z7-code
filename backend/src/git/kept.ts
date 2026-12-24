// A file as it was before it was rejected, to put exactly that back.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { write } from "../workspace/editing.ts";
import type { ChatFiles } from "../workspace/files.ts";

export type Kept = { kind: "none" } | { kind: "link"; to: string } | { kind: "file"; bytes: Buffer; mode: number } | { kind: "other" };

export function keep(full: string): Kept {
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return { kind: "none" };
  if (stat.isSymbolicLink()) return { kind: "link", to: readlinkSync(full) };
  return stat.isFile() ? { kind: "file", bytes: readFileSync(full), mode: stat.mode & 0o7777 } : { kind: "other" };
}

/** Tells whether something else is there by now. */
export function markOf(k: Kept): string {
  return k.kind === "file" ? `file ${k.mode.toString(8)} ${createHash("sha256").update(k.bytes).digest("hex")}` : k.kind === "link" ? `link ${k.to}` : k.kind;
}

export function putBack(files: Pick<ChatFiles, "locate">, root: string, path: string, k: Kept): void {
  const full = join(root, path);
  if (k.kind === "none") return rmSync(full, { force: true });
  // The nearest folder that is there decides where it would end up.
  let near = dirname(path);
  while (near !== "." && !existsSync(join(root, near))) near = dirname(near);
  const at = near === "." ? null : files.locate(root, near);
  if (at === "outside" || (at !== null && !at.stat.isDirectory())) throw new AppError("conflict", `“${path}” can't be put back, because its folder is something else now.`);
  mkdirSync(dirname(full), { recursive: true });
  if (k.kind === "file") return write(full, k.bytes, k.mode, false);
  rmSync(full, { force: true });
  if (k.kind === "link") symlinkSync(k.to, full);
}
