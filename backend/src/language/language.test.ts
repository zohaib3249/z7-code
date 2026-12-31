import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import type { FileChanges } from "../../../shared/language.ts";
import { hasFence } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import { between, coloursOf, spanAt } from "./answers.ts";
import { typeProblems } from "./check.ts";
import { indentOf, settingsFrom } from "./editorConfig.ts";
import { runFenced } from "./fenced.ts";
import { Helper, noHelpers } from "./helpers.ts";
import { allowOnce, allowOncePython, Languages } from "./languages.ts";
import { oxProblem } from "./oxlint.ts";
import { answer, changedIn, problemsTool } from "./tool.ts";
import { oxlintFor } from "./tools.ts";

const made: string[] = [];
const folder = () => {
  const at = realPath(mkdtempSync(join(tmpdir(), "z7-language-")));
  made.push(at);
  return at;
};
after(() => made.forEach((f) => rmSync(f, { recursive: true, force: true })));

/** The text after the changes, as the editor makes them. */
function changed(text: string, files: FileChanges, path: string): string {
  const starts = [0];
  for (const l of text.split("\n")) starts.push(starts.at(-1)! + l.length + 1);
  const list = (files.find((f) => f.path === path)?.changes ?? []).map((c) => ({ from: starts[c.at[0] - 1]! + c.at[1] - 1, to: starts[c.at[2] - 1]! + c.at[3] - 1, text: c.text }));
  return list.sort((a, b) => b.from - a.from).reduce((t, c) => t.slice(0, c.from) + c.text + t.slice(c.to), text);
}

test(".editorconfig: the nearest one wins, and one that is the top ends the search", () => {
  const top = { text: "root = true\n[*]\nindent_style = space\nindent_size = 2\n[*.py]\nindent_size = 4\n[Makefile]\nindent_style = tab\n", path: "src/a.py" };
  assert.deepEqual(indentOf(settingsFrom([top])), { spaces: true, size: 4 });
  assert.deepEqual(indentOf(settingsFrom([{ ...top, path: "src/a.ts" }])), { spaces: true, size: 2 });
  assert.equal(indentOf(settingsFrom([{ ...top, path: "x/Makefile" }]))?.spaces, false);
  assert.deepEqual(indentOf(settingsFrom([{ text: "[*.{ts,tsx}]\nindent_size = 8", path: "a.ts" }, top])), { spaces: true, size: 8 });
  assert.deepEqual(indentOf(settingsFrom([{ text: "root=true\n[lib/**.js]\nindent_style=tab", path: "lib/a/b.js" }, top])), { spaces: false, size: 4 });
  assert.equal(indentOf({}), null);
});

test("a new text becomes one small change in whole lines", () => {
  for (const [a, b] of [["a\nb\nc", "a\nB\nc"], ["a\nb\nc", "a\nc"], ["a", "x\na\n"], ["", "a\n"], ["a\n", ""], ["x\nx\nx", "x\nx"], ["a\nb\n", "a\nb\nc\n"]] as const) assert.equal(changed(a, [{ path: "f", changes: between(a, b) }], "f"), b, JSON.stringify([a, b]));
  assert.deepEqual(between("a", "a"), []);
  assert.deepEqual(between("a\nb\nc", "a\nB\nc"), [{ at: [2, 1, 2, 2], text: "B" }]);
  assert.deepEqual(spanAt("ab\ncd", 4, 5), [2, 2, 2, 3]);
});

test("colours: kinds without one are left out, and the places stay right", () => {
  const legend = { tokenTypes: ["comment", "variable", "function"], tokenModifiers: ["declaration", "readonly"] };
  // A comment, then on the same line a fixed variable, then a function two lines on.
  assert.deepEqual(coloursOf([0, 0, 3, 0, 0, 0, 5, 2, 1, 2, 2, 1, 4, 2, 0], legend), [0, 5, 2, 13, 0, 2, 1, 4, 10, 0]);
});

test("a rule is allowed once in the way the place needs", () => {
  assert.deepEqual(allowOnce("  let a = 1;", 1, "prefer-const", false), { at: [1, 1, 1, 1], text: "  // eslint-disable-next-line prefer-const\n" });
  assert.match(allowOnce("<div>\n  <img src={x} />\n</div>", 2, "alt", true).text, /^ {2}\{\/\* eslint-disable-next-line alt \*\/\}\n$/);
  assert.match(allowOnce("return (\n  <img />\n)", 2, "alt", true).text, /^ {2}\/\/ /);
  const line = (t: string, c: { at: number[]; text: string }) => t.slice(0, c.at[1]! - 1) + c.text + t.slice(c.at[3]! - 1);
  assert.equal(line("import os  ", allowOncePython("import os  ", 1, "F401")), "import os  # noqa: F401");
  assert.equal(line("import os  # noqa: E501", allowOncePython("import os  # noqa: E501", 1, "F401")), "import os  # noqa: E501, F401");
});

test("what the TypeScript program prints is read, with the lines that go on", () => {
  assert.deepEqual(typeProblems("src/a.ts(3,5): error TS2322: Not this.\n  Because of that.\nFound 1 error.\n", (p) => `web/${p}`), [{ path: "web/src/a.ts", at: [3, 5, 3, 6], level: "error", from: "TypeScript", rule: "TS2322", link: null, text: "Not this.\n  Because of that.", fixable: false }]);
});

test("an agent is told its own problems first, then what broke elsewhere, and what could not be checked", () => {
  const p = (path: string, level: "error" | "warning", fixable = false) => ({ path, at: [2, 3, 2, 4] as [number, number, number, number], level, from: "ESLint", rule: "eqeqeq", link: null, text: "Use ===", fixable });
  const said = answer({ problems: [p("a.ts", "warning", true), p("b.ts", "error"), p("c.ts", "warning")], more: 0, checkers: [{ name: "ESLint", folder: "", state: "ok", why: null }, { name: "TypeScript", folder: "web", state: "failed", why: "It is not installed." }] }, ["a.ts"]);
  assert.match(said, /^1 problem:\na\.ts\n {2}2:3 warning Use === \(ESLint eqeqeq, can be fixed by itself\)/);
  assert.match(said, /not changed here[^]*b\.ts/);
  assert.ok(!said.includes("c.ts"));
  assert.match(said, /TypeScript in web: It is not installed\./);
  assert.match(said, /npx eslint --fix/);
  assert.match(answer({ problems: [], more: 0, checkers: [{ name: "Ruff", folder: "", state: "ok", why: null }] }, ["a.py"]), /^No problems in this file\. Checked with Ruff\.$/);
});

describe("with the project's own TypeScript", { skip: !hasFence() }, () => {
  const root = folder();
  const put = (path: string, text: string) => (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text));
  put("package.json", "{}");
  put("tsconfig.json", '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler", "noEmit": true }, "include": ["src"] }');
  put("src/money.ts", "export function price(amount: number): string {\n  return `${amount} EUR`;\n}\n");
  put("src/card.ts", 'import { b } from "./other";\nexport const text: number = price(3);\n');
  put("src/other.ts", "export const a = 1;\nexport const b = 2;\n");
  put(".env", "KEY=1\n");
  put(".gitignore", "node_modules\n.env\n");
  mkdirSync(join(root, "node_modules"));
  symlinkSync(realPath(join(import.meta.dirname, "../../node_modules/typescript")), join(root, "node_modules/typescript"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  const dataDir = folder();
  const languages = new Languages({ folderOf: () => root, ownOf: (r) => r, pythons: { pick: () => ({ env: null, said: false }) }, dataDir, tell: () => {}, helpers: noHelpers() });
  after(() => languages.stop());
  const card = 'import { b } from "./other";\nexport const text: number = price(3);\n';

  test("problems, the import that is missing, and the way to put it right", async () => {
    const help = await languages.text("t", "src/card.ts", card);
    assert.equal(help.knows, true);
    assert.match(help.by[0]!, /^TypeScript \d/);
    const { problems } = await languages.problems("t", "src/card.ts", "names");
    assert.ok(problems.some((p) => p.rule === "TS2304" && p.level === "error" && p.at[0] === 2), JSON.stringify(problems));
    assert.ok(problems.some((p) => p.faded === "unused"));

    const { list } = await languages.suggest("t", "src/card.ts", { line: 2, column: 33 }, null);
    const own = list.find((s) => s.label === "price");
    assert.ok(own, JSON.stringify(list.slice(0, 5)));
    const { changes } = await languages.more(own.id);
    assert.match(changed(card, [{ path: "src/card.ts", changes }], "src/card.ts"), /import \{ price \} from "\.\/money"/);

    const { fixes } = await languages.fixesAt("t", "src/card.ts", [2, 30, 2, 31]);
    const add = fixes.find((f) => /import/i.test(f.title));
    assert.ok(add, JSON.stringify(fixes));
    assert.match(changed(card, (await languages.fix(add.id)).files, "src/card.ts"), /from "\.\/money"/);
  });

  test("text that was not saved counts, and a file that changes on the disk is noticed", async () => {
    const good = 'import { price } from "./money";\nexport const text: string = price(3);\n';
    await languages.text("t", "src/card.ts", good);
    assert.deepEqual((await languages.problems("t", "src/card.ts", "names")).problems, []);
    const { files } = await languages.tidyFile("t", "src/card.ts", "imports");
    assert.equal(changed(good, files, "src/card.ts"), good);
    const { places } = await languages.places("t", "src/card.ts", { line: 2, column: 30 }, "definition");
    assert.equal(places[0]?.path, "src/money.ts");
    const { files: renamed } = await languages.rename("t", "src/card.ts", { line: 2, column: 30 }, "cost");
    assert.deepEqual(renamed.map((f) => f.path).sort(), ["src/card.ts", "src/money.ts"]);
    assert.ok((await languages.colours("t", "src/card.ts")).data.length > 0);
    assert.match((await languages.hover("t", "src/card.ts", { line: 2, column: 30 })).text, /price\(amount: number\)/);
  });

  test("files with passwords are never given to it", async () => {
    assert.equal((await languages.text("t", ".env", "KEY=1")).knows, false);
    assert.deepEqual((await languages.tidyFile("t", ".env", "format")).files, []);
  });

  test("the whole project, and an agent's own look at what it changed", async () => {
    const checked = await languages.whole(root, null, AbortSignal.timeout(60_000));
    assert.deepEqual(checked.checkers.map((c) => [c.name, c.state]), [["TypeScript", "ok"]]);
    assert.ok(checked.problems.some((p) => p.path === "src/card.ts" && p.rule === "TS2304"));
    assert.deepEqual((await changedIn(root)).sort(), [".gitignore", "package.json", "src/card.ts", "src/money.ts", "src/other.ts", "tsconfig.json"]);
    const tool = problemsTool({ languages, folders: () => [root] });
    assert.match(String(await tool.run({})), /src\/card\.ts\n {2}2:29 error Cannot find name 'price'/);
    assert.match(String(await tool.run({ paths: "src/other.ts" })), /Errors in files that are not changed here[^]*card\.ts/);
    await assert.rejects(tool.run({ folder: "/etc" }), /Only the folders of this chat/);
  });

  test("a check can't write in the repo, read a file with passwords, or reach another computer", async () => {
    const tries = (code: string) => runFenced({ root, also: [] }, process.execPath, ["-e", code]);
    assert.notEqual((await tries(`require("fs").writeFileSync("src/new.ts", "")`)).code, 0);
    assert.notEqual((await tries(`require("fs").readFileSync(".env")`)).code, 0);
    assert.notEqual((await tries(`fetch("https://example.com").then(() => process.exit(0), () => process.exit(3))`)).code, 0);
    assert.equal((await tries(`require("fs").readFileSync("src/card.ts")`)).code, 0);
    assert.equal((await tries(`process.exit(process.env.ANTHROPIC_API_KEY === undefined ? 0 : 1)`)).code, 0);
  });
});

test("Oxlint counts bytes, the editor letters; a rule keeps the name one switches it off with", () => {
  const text = 'const a = "ü€";\nconst é = 1; debugger;\n';
  const bytes = Buffer.from(text);
  const p = oxProblem("a.js", bytes, { message: "no", code: "eslint(no-debugger)", severity: "warning", filename: "a.js", labels: [{ span: { offset: bytes.indexOf("debugger"), length: 9 } }] });
  assert.deepEqual([p.at, p.rule, p.level], [[2, 14, 2, 23], "no-debugger", "warning"]);
  assert.equal(oxProblem("a.jsx", bytes, { message: "no", code: "react(jsx-key)", severity: "error", filename: "", labels: [] }).rule, "react/jsx-key");
  assert.equal(oxProblem("a.js", bytes, { message: "Unexpected token", severity: "error", filename: "", labels: [] }).level, "error");
});

test("the app's own linter looks only where the project has none", () => {
  const root = folder();
  for (const d of ["plain", "biome", "own"]) mkdirSync(join(root, d));
  writeFileSync(join(root, "biome/biome.json"), "{}");
  writeFileSync(join(root, "own/.oxlintrc.json"), "{}");
  assert.deepEqual(oxlintFor(root, "plain/a.ts"), { own: null, config: null });
  assert.equal(oxlintFor(root, "biome/a.ts"), null);
  assert.equal(oxlintFor(root, "own/a.ts")?.config, join(root, "own/.oxlintrc.json"));
  assert.equal(oxlintFor(root, "plain/a.py"), null);
});

test("a helper that is not exactly the file it should be is never used", async () => {
  const root = folder();
  const helper = new Helper(join(root, "x"), "x", [{ from: "data:application/octet-stream;base64,AAAA", sum: "sha256:00", to: "." }]);
  assert.equal(await helper.get(), null);
  assert.deepEqual(readdirSync(root), []);
});
