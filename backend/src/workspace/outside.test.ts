import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { systemFor } from "../system/index.ts";
import { Outside } from "./outside.ts";

const root = mkdtempSync(join(tmpdir(), "z7-outside-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "a"));
for (const f of ["a/x.ts", "-R", "go.command"]) writeFileSync(join(root, f), "");

const SYSTEMS = { mac: [systemFor("darwin"), {}], windows: [systemFor("win32"), { SystemRoot: "C:\\Windows" }], wsl: [systemFor("linux"), { WSL_DISTRO_NAME: "Ubuntu" }], linux: [systemFor("linux"), { DISPLAY: ":0" }], none: [systemFor("linux"), {}] } as const;
function made(system: keyof typeof SYSTEMS = "mac") {
  const ran: string[][] = [];
  const out = new Outside(() => root, (c, a) => {
    ran.push([c, ...a.filter((x) => !x.startsWith("ObjC"))]);
    return Promise.resolve({ code: 0, stdout: c === "osascript" ? JSON.stringify({ usual: "/Applications/B.app", all: ["/Applications/A.app", "/Applications/B.app"] }) : "C:\\x\n" });
  }, SYSTEMS[system][0], SYSTEMS[system][1]);
  return { out, ran };
}

test("the usual program comes first, and only one the Mac named can be used", async () => {
  const { out, ran } = made();
  assert.deepEqual((await out.apps("t", "a/x.ts")).apps, [{ app: "/Applications/B.app", name: "B", usual: true }, { app: "/Applications/A.app", name: "A", usual: false }]);
  await out.open("t", ["a/x.ts"], { app: "/Applications/A.app" });
  assert.deepEqual(ran.at(-1), ["open", "-a", "/Applications/A.app", join(root, "a/x.ts")]);
  await assert.rejects(out.open("t", ["a/x.ts"], { app: "/tmp/evil.app" }), /Pick another/);
});

test("Finder shows several at once; a name can't be taken for an option", async () => {
  const { out, ran } = made();
  await out.open("t", ["a", "-R"], "show");
  assert.deepEqual(ran, [["open", "-R", join(root, "a"), join(root, "-R")]]);
});

test("nothing outside of the chat's folder is opened, and what would run is only shown", async () => {
  const { out, ran } = made();
  for (const p of ["../x", "/etc/hosts", "gone", ".git"]) await assert.rejects(out.open("t", [p], "show"), /no longer there/);
  assert.deepEqual((await out.apps("t", "go.command")).apps, []);
  assert.deepEqual(ran, []);
  assert.equal(made("none").out.where("t").show, null);
});

test("on Windows: Explorer shows it, and the usual program opens it without any command in between", async () => {
  const { out, ran } = made("windows");
  assert.equal(out.where("t").show, "Show in File Explorer");
  await out.open("t", ["a/x.ts"], "show");
  assert.deepEqual(ran.at(-1)!.slice(1), [`/select,${join(root, "a/x.ts")}`]);
  assert.match(ran.at(-1)![0]!, /explorer\.exe$/);
  assert.deepEqual((await out.apps("t", "a/x.ts")).apps, [{ app: "usual", name: "The usual program", usual: false }]);
  assert.deepEqual((await out.apps("t", "go.command")).apps, []);
  assert.deepEqual((await out.apps("t", "a")).apps, []);
  await out.open("t", ["a/x.ts"], { app: "usual" });
  const script = Buffer.from(ran.at(-1)!.at(-1)!, "base64").toString("utf16le");
  assert.match(script, new RegExp(`FileName = '${join(root, "a/x.ts").replace(/[\\/.]/g, "\\$&")}'`));
  await assert.rejects(out.open("t", ["a/x.ts"], { app: "C:\\evil.exe" }), /Pick another/);
});

test("Linux: the file manager is asked to show it, else its folder opens; the usual program opens a file", async () => {
  const { out, ran } = made("linux");
  assert.equal(out.where("t").show, "Show in the file manager");
  await out.open("t", ["a/x.ts"], "show");
  assert.equal(ran.at(-1)![0], "dbus-send");
  assert.ok(ran.at(-1)!.includes(`array:string:file://${join(root, "a/x.ts")}`));
  await out.open("t", ["a/x.ts"], { app: "usual" });
  assert.deepEqual(ran.at(-1), ["xdg-open", join(root, "a/x.ts")]);
});

test("inside of Windows' Linux: File Explorer shows it by the path Windows knows", async () => {
  const { out, ran } = made("wsl");
  assert.equal(out.where("t").show, "Show in File Explorer");
  await out.open("t", ["a/x.ts"], "show");
  assert.deepEqual(ran.at(-1), ["explorer.exe", `/select,\\\\wsl.localhost\\Ubuntu${join(root, "a/x.ts").replaceAll("/", "\\")}`]);
});
