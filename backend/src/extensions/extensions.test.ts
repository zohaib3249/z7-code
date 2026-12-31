import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionParts } from "../../../shared/extensions.ts";
import { Extensions } from "./extensions.ts";
import { readParts } from "./parts.ts";

const place = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), "z7-ext-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
function write(top: string, files: Record<string, unknown>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), typeof text === "string" ? text : JSON.stringify(text));
  }
  return top;
}
const NIGHT = {
  "package.json": { name: "night", displayName: "%title%", description: "Dark.", version: "1.2.0", main: "./run.js", contributes: { themes: [{ label: "Night", uiTheme: "vs-dark", path: "./t/night.json" }, { label: "Day", uiTheme: "vs", path: "./t/day.json" }], iconThemes: [{ id: "n", label: "Night icons", path: "./i/icons.json" }] } },
  "package.nls.json": { title: "Night and day" },
  "run.js": "throw new Error('never run');",
  "t/base.json": '{ // with comments\n "colors": { "editor.background": "#000000", "editor.foreground": "#ffffff" }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#777777" } },] }',
  "t/night.json": { include: "./base.json", colors: { "editor.background": "#101010", "editor.border": "url(x)" }, tokenColors: [{ scope: "keyword, storage", settings: { foreground: "#ff0000", fontStyle: "bold" } }, { scope: "bad", settings: { foreground: "red" } }] },
  "t/day.json": { colors: { "editor.background": "#ffffff" } },
  "i/icons.json": { iconDefinitions: { ts: { iconPath: "./ts.svg" }, out: { iconPath: "../../../secret.svg" }, letter: { fontCharacter: "E" } }, file: "ts", fileNames: { "Dockerfile": "ts" }, light: { file: "ts" } },
  "i/ts.svg": "<svg/>",
};

test("what is light is read, with files it takes over from; nothing outside of the extension", (t) => {
  const dir = place(t);
  writeFileSync(join(dir, "secret.svg"), "<svg>secret</svg>");
  const top = write(join(dir, "a/ext"), NIGHT);
  symlinkSync(join(dir, "secret.svg"), join(top, "i/link.svg"));
  const { row, themes, icons } = readParts(top, "me.night");
  assert.deepEqual([row.title, row.version, row.leftOut], ["Night and day", "1.2.0", true]);
  assert.deepEqual(row.themes, [{ id: "me.night#0", title: "Night", dark: true }, { id: "me.night#1", title: "Day", dark: false }]);
  assert.deepEqual(themes[0]!.colors, { "editor.background": "#101010", "editor.foreground": "#ffffff" });
  assert.deepEqual(themes[0]!.rules, [{ scopes: ["comment"], foreground: "#777777" }, { scopes: ["keyword", "storage"], foreground: "#ff0000", fontStyle: "bold" }]);
  assert.deepEqual(icons[0]!.pictures, { ts: "<svg/>" });
  assert.deepEqual(icons[0]!.names, { file: "ts", fileNames: { dockerfile: "ts" }, light: { file: "ts" } });
});

test("snippets and languages; a program alone is refused in plain words", (t) => {
  const top = write(join(place(t), "ext"), {
    "package.json": { name: "zig", contributes: { languages: [{ id: "zig", aliases: ["Zig"], extensions: [".zig"] }, { id: "other" }], grammars: [{ language: "zig", scopeName: "source.zig", path: "g.json" }], snippets: [{ language: "zig", path: "s.json" }] } },
    "g.json": { scopeName: "source.zig", patterns: [] },
    "s.json": { Function: { prefix: ["fn"], body: ["fn $1() {", "}"], description: "A function" }, empty: { body: "x" } },
  });
  const { row, snippets, grammars } = readParts(top, "me.zig");
  assert.deepEqual([row.languages, row.snippets], [["Zig"], 1]);
  assert.deepEqual(snippets, [{ languages: ["zig"], list: [{ prefix: ["fn"], body: "fn $1() {\n}", about: "A function" }] }]);
  assert.equal(grammars[0]!.language, "zig");
  const program = write(join(place(t), "ext"), { "package.json": { name: "go", main: "x.js", contributes: { commands: [] } } });
  assert.throws(() => readParts(program, "me.go"), /is a program for VS Code/);
});

test("searched, added, picked and removed; what is damaged or gone is said", async (t) => {
  const dir = place(t);
  write(join(dir, "pack/extension"), NIGHT);
  execFileSync(process.platform === "darwin" ? "/usr/bin/bsdtar" : "bsdtar", ["--format=zip", "-cf", join(dir, "night.vsix"), "-C", join(dir, "pack"), "extension"]);
  const packed = readFileSync(join(dir, "night.vsix"));
  let sum = createHash("sha256").update(packed).digest("hex");
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url!);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const one = { namespace: "me", name: "night", displayName: "Night", version: "1.2.0", downloadCount: 7, files: { download: `${base}/night.vsix`, sha256: `${base}/sum` } };
    if (req.url === "/night.vsix") return void res.end(packed);
    if (req.url === "/sum") return void res.end(sum);
    if (req.url!.startsWith("/api/-/search")) return void res.end(JSON.stringify({ extensions: [one, { namespace: "../x", name: "y" }] }));
    if (req.url === "/api/me/night") return void res.end(JSON.stringify(one));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const told: string[] = [];
  const options = { folder: join(dir, "kept"), from: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, changes: { tell: (what: string) => void told.push(what) } };
  const all = new Extensions(options);
  assert.deepEqual(all.list(), { extensions: [], use: { dark: null, light: null, icons: null } });
  assert.deepEqual((await all.search("night", "themes")).found.map((f) => [f.id, f.here]), [["me.night", false]]);
  assert.match(asked[0]!, /query=night&category=Themes/);

  const good = sum;
  sum = "0".repeat(64);
  await assert.rejects(all.add("me.night"), /damaged/);
  sum = good;
  await assert.rejects(all.add("me.nobody"), /no extension “me.nobody”/);
  await assert.rejects(all.add("../../x"), /publisher\.name/);
  const { use, extensions } = await all.add("me.night");
  assert.deepEqual(use, { dark: "me.night#0", light: "me.night#1", icons: "me.night#0" });
  assert.ok(extensions[0]!.sizeBytes > 100);
  assert.ok(told.includes("extensions"));
  assert.deepEqual(readdirSync(options.folder).sort(), ["me.night.json", "use"]);
  assert.equal((JSON.parse(all.parts("me.night")!) as ExtensionParts).themes.length, 2);
  assert.equal(all.parts("../../secret"), null);

  // After a restart it is all still there.
  const again = new Extensions(options);
  assert.equal(again.list().use.dark, "me.night#0");
  assert.equal(again.setUse({ dark: null }).use.dark, null);
  assert.throws(() => again.setUse({ dark: "me.night#1" }), /no longer there/);
  assert.deepEqual(again.remove("me.night"), { extensions: [], use: { dark: null, light: null, icons: null } });
  assert.equal(existsSync(join(options.folder, "me.night.json")), false);
  assert.throws(() => again.remove("me.night"), /not here any more/);
});
