import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Outside } from "./outside.ts";

const root = mkdtempSync(join(tmpdir(), "z7-outside-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "a"));
for (const f of ["a/x.ts", "-R", "go.command"]) writeFileSync(join(root, f), "");

function made(system: "mac" | "windows" | null = "mac") {
  const ran: string[][] = [];
  const out = new Outside(() => root, (c, a) => {
    ran.push([c, ...a.filter((x) => !x.startsWith("ObjC"))]);
    return Promise.resolve({ code: 0, stdout: c === "osascript" ? JSON.stringify({ usual: "/Applications/B.app", all: ["/Applications/A.app", "/Applications/B.app"] }) : "C:\\x\n" });
  }, system);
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
  assert.equal(made(null).out.where("t").show, null);
});
