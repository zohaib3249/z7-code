import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, lstatSync, readdirSync, realpathSync, rmSync, statfsSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";
import type { ArchiveEntry } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { system32 } from "../lib/powershell.ts";

// Zip, rar, 7z, tar and their like. libarchive reads all of them; macOS brings it along as `bsdtar`. It takes no path that
// leads out of the folder it unpacks into, neither by "..", from the root, nor through a link in the archive.

// Windows 10 and 11 bring it as their own tar.exe. Git's tar, which may come first in PATH, is another one that reads no zip.
const TOOL = process.platform === "darwin" ? "/usr/bin/bsdtar" : process.platform === "win32" ? system32("tar.exe") : "bsdtar";
const ENV = { ...process.env, LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };
export const MAX_ENTRIES = 20_000;
const LIST_MS = 2 * 60_000;
const UNPACK_MS = 30 * 60_000;
/** Room that stays free on the disk. */
const SPARE = 1024 ** 3;

/** One packed file, not a folder of them. */
const single = (file: string) => /^(.+)\.(gz|zst)$/i.exec(basename(file).replace(/\.(tar|cpio)\.(gz|zst)$/i, ""));

export async function entriesOf(file: string): Promise<{ entries: ArchiveEntry[]; more: number; bytes: number }> {
  const one = single(file);
  if (one) return { entries: [{ path: one[1]!, folder: false, sizeBytes: null }], more: 0, bytes: 0 };
  // Its own form of a list, "mtree", has each name on one line, whatever signs are in it.
  const r = await exec(TOOL, ["-cf", "-", "--format=mtree", "--options=!all,size,type", `@${file}`], { env: ENV, timeoutMs: LIST_MS, maxBytes: 64 * 1024 * 1024, apart: true });
  if (r.missing) throw noTool();
  const all = r.stdout.split("\n").flatMap((l) => entryOf(l) ?? []);
  if (r.code !== 0 && all.length === 0) throw problem(r.stderr, r.timedOut);
  // Folders on the way are not always named.
  const known = new Map(all.map((e) => [e.path, e]));
  for (const { path } of all) for (let at = dirname(path); at !== "." && at !== "/" && !known.has(at); at = dirname(at)) known.set(at, { path: at, folder: true, sizeBytes: null });
  const entries = [...known.values()];
  return { entries: entries.slice(0, MAX_ENTRIES), more: Math.max(0, entries.length - MAX_ENTRIES), bytes: all.reduce((n, e) => n + (e.sizeBytes ?? 0), 0) };
}

function entryOf(line: string): ArchiveEntry | null {
  const m = /^(\S+) (.*)$/.exec(line);
  if (!m || line.startsWith("#") || line.startsWith("/set")) return null;
  const path = Buffer.from(m[1]!.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8))), "latin1").toString("utf8").replace(/^(\.?\/)+/, "").replace(/\/+$/, "");
  if (path === "" || path === ".") return null;
  const size = /\bsize=(\d+)/.exec(m[2]!);
  return { path: path.normalize("NFC"), folder: /\btype=dir\b/.test(m[2]!), sizeBytes: size ? Number(size[1]) : null };
}

/** One file out of it, for looking at. */
export async function readEntry(file: string, path: string, max: number): Promise<Buffer> {
  const one = single(file);
  const parts: Buffer[] = [];
  let bytes = 0;
  const keep = new Transform({
    transform(chunk: Buffer, _, done) {
      bytes += chunk.length;
      if (bytes > max) return done(new AppError("bad_request", "This file is too big to be shown from inside the archive. Unpack it first."));
      parts.push(chunk);
      done();
    },
  });
  if (one) {
    if (path !== one[1]) throw new AppError("not_found", "This file is not in the archive.");
    await pipeline(createReadStream(file), unzipper(file), keep).catch((err: unknown) => Promise.reject(err instanceof AppError ? err : problem("", false)));
    return Buffer.concat(parts);
  }
  // Names are patterns there. A Mac may have written "ü" as two signs, so what is not plain fits any.
  const pattern = path.replace(/[\\*?[\]]/g, "\\$&").replace(/[^\u0020-\u007e]+/g, "*");
  const child = spawn(TOOL, ["-xOf", file, ...noQuestion(file), "--fast-read", "--", pattern], { env: ENV, stdio: ["ignore", "pipe", "pipe"], detached: true, windowsHide: true });
  const timer = setTimeout(() => child.kill("SIGKILL"), LIST_MS);
  let said = "";
  child.stderr.on("data", (d: Buffer) => void (said = (said + d.toString()).slice(-4000)));
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? noTool() : err));
    child.on("close", resolve);
  });
  ended.catch(() => {});
  try {
    await pipeline(child.stdout, keep);
    if ((await ended) !== 0) throw /not found in archive/i.test(said) ? new AppError("not_found", "This file is not in the archive.") : problem(said, false);
    return Buffer.concat(parts);
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
}

/** All of it into `folder`, which is there and empty. `skipped` = what was left out because it was not safe. */
export async function unpackInto(file: string, folder: string): Promise<{ skipped: number }> {
  const { bavail, bsize } = statfsSync(folder);
  const room = bavail * bsize - SPARE;
  const one = single(file);
  if (one) {
    let bytes = 0;
    const count = new Transform({ transform: (chunk: Buffer, _, done) => ((bytes += chunk.length) > room ? done(noRoom()) : done(null, chunk)) });
    await pipeline(createReadStream(file), unzipper(file), count, createWriteStream(join(folder, one[1]!), { flags: "wx" })).catch((err: unknown) => Promise.reject(err instanceof AppError ? err : problem("", false)));
    return { skipped: 0 };
  }
  if ((await entriesOf(file)).bytes > room) throw noRoom();
  const r = await exec(TOOL, ["-xf", file, "-C", folder, ...noQuestion(file), "--no-same-owner", "--no-same-permissions", "--no-xattrs", "--no-acls"], { env: ENV, timeoutMs: UNPACK_MS, maxBytes: 8 * 1024 * 1024, apart: true });
  if (r.missing) throw noTool();
  const refused = r.stderr.split("\n").filter((l) => /Path contains '\.\.'|Cannot extract through symlink/.test(l));
  if (r.code !== 0) {
    const others = r.stderr.split("\n").filter((l) => l.trim() !== "" && !refused.includes(l) && !/Error exit delayed|Removing leading/.test(l));
    if (refused.length === 0 || others.length > 0) throw problem(r.stderr, r.timedOut);
  }
  return { skipped: refused.length + tidy(realpathSync(folder)) };
}

/** Takes out links that lead elsewhere, and what git would run by itself. */
function tidy(top: string): number {
  let out = 0;
  const look = (folder: string) => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      const at = join(folder, e.name);
      const bad = e.name.toLowerCase() === ".git" || (e.isSymbolicLink() ? !staysIn(at, top) : !e.isDirectory() && (!e.isFile() || lstatSync(at).nlink > 1));
      if (bad) {
        rmSync(at, { recursive: true, force: true });
        out += 1;
      } else if (e.isDirectory()) look(at);
    }
  };
  look(top);
  return out;
}
function staysIn(link: string, top: string): boolean {
  try {
    return realpathSync(link).startsWith(top + sep);
  } catch {
    return false; // leads to nothing
  }
}

const unzipper = (file: string) => (/\.zst$/i.test(file) ? createZstdDecompress() : createGunzip());
/** Else it asks for a password again and again. With a wrong one it says so. */
const noQuestion = (file: string) => (/\.(zip|jar|cbz)$/i.test(file) ? ["--passphrase", "-"] : []);
const noTool = () => new AppError("conflict", process.platform === "win32" ? "This computer can't open archives: the tar program of Windows is missing. Update Windows, then try again." : "This computer can't open archives yet. Install “libarchive-tools”, then try again.");
const noRoom = () => new AppError("conflict", "There is not enough room on the disk to unpack this. Make some room, then try again.");
function problem(said: string, timedOut: boolean): AppError {
  if (timedOut) return new AppError("busy", "This archive took too long. Unpack it with another program.");
  if (/passphrase|encrypt/i.test(said)) return new AppError("conflict", "This archive has a password, and those can't be opened here. Unpack it with another program.");
  if (/No space left/i.test(said)) return noRoom();
  return new AppError("conflict", "This archive can't be read. It may be damaged or not complete. Get it again, or try another program.");
}
