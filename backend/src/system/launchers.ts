// The programs of a Python environment on Windows (pytest.exe, pip.exe) are small launchers that know by heart which
// python.exe they start. A copy of the environment elsewhere has to name its own one. Three kinds are made:
// - pip's (distlib): the launcher, then "#!C:\…\python.exe", then a zip. It finds that line back from the zip, so it may get longer.
// - uv's before 0.7: the launcher, a zip, the path, its length in 4 bytes, and "UVSC" or "UVPY". The length is written anew.
// - uv's now: the path is a resource inside the program, which can't be made longer in place. Python itself can run the
//   zip at its end, so the copy gets a .cmd for PowerShell and cmd and a script for Git's bash that do just that.
import { renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export type Moved = { bytes: Buffer } | { zip: true } | null;

const EOCD = Buffer.from("PK\x05\x06", "latin1");
const LOCAL = Buffer.from("PK\x03\x04", "latin1");

/** Where the zip at the end of the file begins. -1 = there is none. */
function zipStart(bytes: Buffer): number {
  const end = bytes.lastIndexOf(EOCD);
  if (end < 0 || end + 22 > bytes.length) return -1;
  const start = end - bytes.readUInt32LE(end + 12) - bytes.readUInt32LE(end + 16);
  return start >= 0 && bytes.subarray(start, start + 4).equals(LOCAL) ? start : -1;
}

/** What is to become of a launcher so it starts the Python `swap` names. Null = nothing to change, or it can't be known. */
export function movedLauncher(bytes: Buffer, swap: (text: string) => string): Moved {
  const tail = bytes.subarray(-4).toString("latin1");
  if (tail === "UVSC" || tail === "UVPY") {
    const size = bytes.readUInt32LE(bytes.length - 8);
    const at = bytes.length - 8 - size;
    if (at < 0) return null;
    const path = bytes.subarray(at, bytes.length - 8).toString("utf8");
    const now = swap(path);
    if (now === path) return null;
    const fresh = Buffer.from(now, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(fresh.length);
    return { bytes: Buffer.concat([bytes.subarray(0, at), fresh, length, bytes.subarray(-4)]) };
  }
  const zip = zipStart(bytes);
  if (zip < 0) return null;
  // pip's: the line right before the zip.
  const line = bytes.lastIndexOf(Buffer.from("#!", "latin1"), zip);
  if (line >= 0 && zip - line <= 4096 && bytes[zip - 1] === 0x0a && !bytes.subarray(line, zip - 1).includes(0x0a)) {
    const text = bytes.subarray(line, zip).toString("utf8");
    const now = swap(text);
    return now === text ? null : { bytes: Buffer.concat([bytes.subarray(0, line), Buffer.from(now, "utf8"), bytes.subarray(zip)]) };
  }
  // uv's: the old path stands in the program somewhere. Only when it does, or the copy would lose nothing by staying.
  const text = bytes.toString("latin1");
  return swap(text) === text ? null : { zip: true };
}

/**
 * Makes `file` (a launcher in Scripts) start the copy's Python. With uv's of today the program becomes `name.pyz`, run by
 * the copy's python.exe through `name.cmd` and `name`. False = it was left as it was.
 */
export function moveLauncher(file: string, bytes: Buffer, swap: (text: string) => string): boolean {
  const moved = movedLauncher(bytes, swap);
  if (moved === null) return false;
  if ("bytes" in moved) {
    writeFileSync(file, moved.bytes);
    return true;
  }
  const folder = dirname(file);
  const name = basename(file).replace(/\.exe$/i, "");
  renameSync(file, join(folder, `${name}.pyz`));
  writeFileSync(join(folder, `${name}.cmd`), `@"%~dp0python.exe" "%~dp0${name}.pyz" %*\r\n`);
  writeFileSync(join(folder, name), `#!/bin/sh\nhere=$(dirname "$0")\nexec "$here/python.exe" "$here/${name}.pyz" "$@"\n`);
  return true;
}
