import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { copyTree, wslPath } from "./files.ts";
import { systemFor } from "./index.ts";

const [mac, windows, linux] = [systemFor("darwin"), systemFor("win32"), systemFor("linux")];
const WIN = { SystemRoot: "C:\\Windows" };
const root = mkdtempSync(join(tmpdir(), "z7-files-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("the Trash: trash on a Mac, the Recycle Bin through PowerShell on Windows, gio on Linux", () => {
  assert.deepEqual(mac.files.trashCommand(["/a b"]), { program: "/usr/bin/trash", args: ["/a b"] });
  assert.deepEqual(linux.files.trashCommand(["/x"]), { program: "gio", args: ["trash", "/x"] });
  const w = windows.files.trashCommand(["C:\\a"], WIN);
  assert.equal(w.program, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.match(Buffer.from(w.args.at(-1)!, "base64").toString("utf16le"), /SendToRecycleBin/);
});

test("showing a file: Finder, File Explorer, or the file manager of a Linux desktop and its folder after", () => {
  assert.deepEqual(mac.files.revealCommands("/a/x"), [{ program: "open", args: ["-R", "/a/x"] }]);
  assert.deepEqual(windows.files.revealCommands("C:\\a\\x", WIN), [{ program: "C:\\Windows\\System32\\explorer.exe", args: ["/select,C:\\a\\x"], sure: false }]);
  const l = linux.files.revealCommands("/home/a/my file", {});
  assert.equal(l[0]!.program, "dbus-send");
  assert.ok(l[0]!.args.includes("array:string:file:///home/a/my%20file"));
  assert.deepEqual(l[1], { program: "xdg-open", args: ["/home/a"] });
  assert.deepEqual(linux.files.revealCommands("/mnt/c/Users/a", { WSL_DISTRO_NAME: "Ubuntu" }), [{ program: "explorer.exe", args: ["/select,C:\\Users\\a"], sure: false }]);
  assert.equal(wslPath("/home/a/x", { WSL_DISTRO_NAME: "Ubuntu" }), "\\\\wsl.localhost\\Ubuntu\\home\\a\\x");
  assert.equal(wslPath("/home/a/x", {}), null);
});

test("opening files with their usual program; a Mac with the one picked", () => {
  assert.deepEqual(mac.files.openCommands(["/a", "/b"], "/Applications/A.app"), [{ program: "open", args: ["-a", "/Applications/A.app", "/a", "/b"] }]);
  assert.deepEqual(linux.files.openCommands(["/a", "/b"]), [{ program: "xdg-open", args: ["/a"] }, { program: "xdg-open", args: ["/b"] }]);
  assert.match(Buffer.from(windows.files.openCommands(["C:\\a.txt"], undefined, WIN)[0]!.args.at(-1)!, "base64").toString("utf16le"), /FileName = 'C:\\a\.txt'/);
  assert.equal(mac.files.listsOpeners, true);
  assert.equal(windows.files.listsOpeners, false);
});

test("archives: bsdtar, or the tar of Windows itself by its whole path; a zip of a folder", () => {
  assert.equal(mac.files.archiver({}).program, "/usr/bin/bsdtar");
  assert.equal(mac.files.archiver({}).env.LC_ALL, "en_US.UTF-8");
  assert.equal(windows.files.archiver(WIN).program, "C:\\Windows\\System32\\tar.exe");
  assert.match(windows.files.archiver(WIN).missing, /Update Windows/);
  assert.match(linux.files.archiver({}).missing, /libarchive-tools/);
  assert.deepEqual(mac.files.zipHere(), { program: "/usr/bin/zip", args: ["-qry", "-", "."] });
  assert.deepEqual(windows.files.zipHere(WIN), { program: "C:\\Windows\\System32\\tar.exe", args: ["--format", "zip", "-cf", "-", "."] });
  assert.equal(linux.files.zipHere({ PATH: "" }).program, "bsdtar");
});

test("a folder copied file by file, as on Windows: into one that is there, links kept, and stopped halfway", async () => {
  const from = join(root, "from");
  mkdirSync(join(from, "deep", "er"), { recursive: true });
  writeFileSync(join(from, "a.txt"), "a");
  writeFileSync(join(from, "deep", "er", "b.txt"), "b");
  symlinkSync("a.txt", join(from, "link"));
  const to = join(root, "to");
  mkdirSync(to);
  writeFileSync(join(to, "a.txt"), "old");
  assert.equal(await copyTree(from, to, { into: true }), true);
  assert.equal(readFileSync(join(to, "a.txt"), "utf8"), "a");
  assert.equal(readFileSync(join(to, "deep", "er", "b.txt"), "utf8"), "b");
  assert.ok(lstatSync(join(to, "link")).isSymbolicLink());
  assert.equal(readlinkSync(join(to, "link")), "a.txt");
  // Made as the copy, and it refuses to write over what is there.
  assert.equal(await copyTree(from, join(root, "fresh")), true);
  assert.equal(await copyTree(from, join(root, "fresh")), false);
  const stop = new AbortController();
  stop.abort();
  assert.equal(await copyTree(from, join(root, "stopped"), { signal: stop.signal }), false);
  assert.equal(existsSync(join(root, "stopped", "deep", "er", "b.txt")), false);
});

test("this computer's own copy: cp with a clone on a Mac", { skip: process.env.Z7_SKIP_CP === "1" }, async () => {
  const here = systemFor(process.platform);
  const from = join(root, "cp-from");
  mkdirSync(join(from, "x"), { recursive: true });
  writeFileSync(join(from, "x", "f"), "f");
  assert.equal(await here.files.copyFolder(from, join(root, "cp-to"), { keepTimes: true }), true);
  assert.equal(readFileSync(join(root, "cp-to", "x", "f"), "utf8"), "f");
  mkdirSync(join(root, "cp-into"));
  assert.equal(await here.files.copyFolder(from, join(root, "cp-into"), { into: true }), true);
  assert.equal(readFileSync(join(root, "cp-into", "x", "f"), "utf8"), "f");
  assert.ok((await here.files.folderSize(from)) > 0);
});
