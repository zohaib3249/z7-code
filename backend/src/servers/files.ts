import { createHash, randomBytes } from "node:crypto";
import type { FileTask, RemoteFile, RemoteText } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";
import { checkFileName, checkPath, folderOf, joined, nameOf, quoted } from "./names.ts";
import { type Attrs, each, type Entry, isFile, isFolder, isLink, type Sftp, SftpError } from "./sftp.ts";
import type { Master } from "./ssh.ts";

const MOST = 20_000;
/** More is no text one edits in a page. */
export const MAX_TEXT = 2 * 1024 * 1024;
const LINKS = 1_000;
const no = (text: string) => new AppError("bad_request", text);
const shaOf = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const kindOf = (a: Attrs): "folder" | "file" | "other" => (isFolder(a) ? "folder" : isFile(a) ? "file" : "other");

export async function listFolder(sftp: Sftp, path: string | null): Promise<{ path: string; files: RemoteFile[]; cut: boolean }> {
  const at = await sftp.real(path === null ? "." : checkPath(path));
  const { entries, cut } = await sftp.list(at, MOST);
  const leads = new Map<string, RemoteFile["to"]>();
  await each(entries.filter(isLink).slice(0, LINKS), async (e) => leads.set(e.name, await sftp.stat(joined(at, e.name)).then(kindOf, () => null)));
  return { path: at, cut, files: entries.map((e) => row(e, leads.get(e.name) ?? null)) };
}
function row(e: Entry, to: RemoteFile["to"]): RemoteFile {
  const [, , owner = "", group = ""] = e.long.split(/\s+/);
  return { name: e.name, kind: isLink(e) ? "link" : kindOf(e), to, size: e.size, at: e.at, mode: e.mode & 0o7777, owner, group };
}

const isText = (b: Buffer): boolean => {
  if (b.subarray(0, 8_000).includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
};

export async function readText(sftp: Sftp, given: string): Promise<RemoteText> {
  const path = checkPath(given);
  const a = await sftp.stat(path);
  const about = { size: a.size, mode: a.mode & 0o7777 };
  if (!isFile(a)) throw no(isFolder(a) ? "This is a folder." : "This is no file that can be opened. It belongs to the system of the server.");
  if (a.size > MAX_TEXT) return { kind: "large", ...about };
  // Files of the system say they are empty and are not.
  const b = await sftp.bytes(path, MAX_TEXT + 1);
  if (b.length > MAX_TEXT) return { kind: "large", ...about };
  return isText(b) ? { kind: "text", text: b.toString("utf8"), sha: shaOf(b), ...about } : { kind: "binary", ...about };
}

/** Whole or not at all: it is written beside the old one, then takes its place. */
export async function writeText(sftp: Sftp, given: string, text: string, sha: string | null, over: boolean): Promise<{ sha: string }> {
  // A link stays a link.
  const path = await sftp.real(checkPath(given)).catch(() => checkPath(given));
  const now = Buffer.from(text);
  if (now.length > MAX_TEXT) throw no("This is too long to be saved from here. Upload it as a file.");
  const old = await sftp.stat(path).catch((err: unknown) => {
    if (err instanceof SftpError && err.status === 2) return null;
    throw err;
  });
  if (old && !isFile(old)) throw no("There is a folder with this name.");
  if (!over) {
    if (sha === null && old) throw new AppError("conflict", "There is a file with this name already.");
    if (sha !== null && !old) throw new AppError("conflict", "This file was deleted on the server meanwhile. Save again to make it anew.");
    if (sha !== null && shaOf(await sftp.bytes(path, MAX_TEXT + 1)) !== sha) throw new AppError("conflict", "Somebody changed this file on the server since you opened it. Save again to write over it, or open it anew to see the change.");
  }
  if (old === null) {
    await sftp.write(path, [now], "new");
    return { sha: shaOf(now) };
  }
  const part = joined(folderOf(path), `.${nameOf(path).slice(0, 200)}.${randomBytes(4).toString("hex")}.z7-part`);
  try {
    await sftp.write(part, [now], "new");
    const mine = await sftp.stat(part);
    if (mine.uid !== old.uid) throw new SftpError(3, "");
    await sftp.mode(part, old.mode & 0o7777);
    await sftp.replace(part, path);
  } catch (err) {
    await sftp.remove(part).catch(() => {});
    // Nothing may be made in that folder, or the file belongs to somebody else and has to stay theirs: right into it then.
    if (!(err instanceof SftpError) || err.status !== 3) throw err;
    await sftp.write(path, [now], "empty");
  }
  return { sha: shaOf(now) };
}

export async function doFiles(sftp: Sftp, master: Master, task: FileTask): Promise<void> {
  const shell = async (command: string) => {
    const r = await master.run(command, { timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new AppError("conflict", /permission denied|not permitted/i.test(r.stderr) ? "Your user on the server is not allowed to do this. Nothing more was changed." : /no space/i.test(r.stderr) ? "The disk of the server is full. Make room there, then try again." : "The server could not do this. Refresh the list to see what is there now.");
  };
  switch (task.do) {
    case "folder":
    case "file": {
      const path = named(task.path);
      if ((await sftp.find(path)) !== null) throw new AppError("conflict", `“${nameOf(path)}” is there already. Choose another name.`);
      return task.do === "folder" ? sftp.folder(path) : sftp.write(path, [], "new");
    }
    case "rename":
      return sftp.rename(named(task.path), named(task.to));
    case "mode":
      if (!Number.isInteger(task.mode) || task.mode < 0 || task.mode > 0o7777) throw no("These rights can't be set.");
      return each(task.paths.map(named), (p) => sftp.mode(p, task.mode));
    case "delete":
      for (const p of task.paths.map(named)) await sftp.removeAll(p);
      return;
    case "copy":
    case "move": {
      const to = checkPath(task.to);
      if (!isFolder(await sftp.stat(to))) throw no("Choose a folder to put it in.");
      for (const p of task.paths.map(named)) {
        if (to === p || to.startsWith(`${p}/`)) throw no(`“${nameOf(p)}” can't go into itself. Choose another folder.`);
        const same = folderOf(p) === to;
        if (task.do === "move") {
          if (same) continue;
          await sftp.rename(p, joined(to, nameOf(p))).catch(async (err: unknown) => {
            // Another disk: the server has to copy it over.
            if (!(err instanceof SftpError) || err.status !== 4 || (await sftp.find(joined(to, nameOf(p)))) !== null) throw err;
            await shell(`mv -n -- ${quoted(p)} ${quoted(joined(to, nameOf(p)))}`);
          });
        } else await shell(`cp -RPp -- ${quoted(p)} ${quoted(await free(sftp, to, nameOf(p), same))}`);
      }
    }
  }
}
function named(path: string): string {
  const at = checkPath(path);
  if (at === "/") throw no("This can't be done with the whole server.");
  checkFileName(nameOf(at));
  return at;
}
/** A copy in the same folder gets a name of its own; elsewhere nothing is written over. */
async function free(sftp: Sftp, folder: string, name: string, same: boolean): Promise<string> {
  if ((await sftp.find(joined(folder, name))) === null) return joined(folder, name);
  if (!same) throw new AppError("conflict", `“${name}” is in that folder already. Rename one of them first.`);
  const dot = name.lastIndexOf(".");
  const [start, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const path = joined(folder, `${start} copy${n === 1 ? "" : ` ${n}`}${end}`);
    if ((await sftp.find(path)) === null) return path;
  }
}
