// What the play buttons offer for a file, and the command each one types.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { playByHand, playsOf } from "./plays.ts";

function repo(t: TestContext, files: Record<string, string>, venv = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "z7-play-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text));
  const pythons = { pick: () => ({ env: venv ? { home: join(root, ".venv") } : null }) };
  return (path: string) => playsOf(root, path, files[path]!, pythons).map((p) => {
    const by = playByHand(root, path, files[path]!, p.id, pythons);
    return `${p.line ?? "-"} ${p.text} | ${relative(root, by.cwd)}$ ${by.text}`;
  });
}

test("Python: a file, tests with pytest, Django and unittest, each at its line", (t) => {
  const tests = "import x\n\nclass TestCart:\n    def test_add(self):\n        pass\n\n    def helper(self):\n        pass\n\ndef test_all():\n    pass\n";
  const own = repo(t, { "api/pyproject.toml": "[tool.pytest.ini_options]\n", "api/jobs/run me.py": "", "api/tests/test_cart.py": tests }, true);
  assert.deepEqual(own("api/jobs/run me.py"), ["- Run this file | api$ python 'jobs/run me.py'"]);
  assert.deepEqual(own("api/tests/test_cart.py"), [
    "- Run the tests in this file | api$ python -m pytest tests/test_cart.py",
    "3 Run the tests of TestCart | api$ python -m pytest tests/test_cart.py::TestCart",
    "4 Run test_add | api$ python -m pytest tests/test_cart.py::TestCart::test_add",
    "10 Run test_all | api$ python -m pytest tests/test_cart.py::test_all",
  ]);
  const django = repo(t, { "manage.py": "", "shop/tests.py": "class Cart(TestCase):\n    def test_add(self): ...\n" });
  assert.deepEqual(django("manage.py"), ["- Start the server | $ python3 manage.py runserver", "- Run all tests | $ python3 manage.py test"]);
  assert.deepEqual(django("shop/tests.py").at(-1), "2 Run test_add | $ python3 manage.py test shop.tests.Cart.test_add");
  assert.deepEqual(repo(t, { "test_a.py": "class A(unittest.TestCase):\n    def test_b(self): ...\n" })("test_a.py").at(-1), "2 Run test_b | $ python3 -m unittest test_a.A.test_b");
});

test("scripts of a package.json, with the project's own package manager, each at its line", (t) => {
  const pack = '{\n  "name": "web",\n  "dev": 1,\n  "scripts": {\n    "dev": "vite",\n    "test:unit": "vitest",\n    "it\'s": "x"\n  }\n}\n';
  const own = repo(t, { "pnpm-lock.yaml": "", "web/package.json": pack });
  assert.deepEqual(own("web/package.json"), ["5 Run dev | web$ pnpm run dev", "6 Run test:unit | web$ pnpm run test:unit", "7 Run it's | web$ pnpm run 'it'\\''s'"]);
  assert.deepEqual(repo(t, { "package.json": "{ half" })("package.json"), []);
});

test("JavaScript and TypeScript tests with the runner the file or the project names", (t) => {
  const body = 'describe("cart", () => {\n  it("adds (one)", () => {});\n  it.each([1])("n %s", () => {});\n  it(`x ${1}`, () => {});\n});\n';
  const of = (dep: string, head = "") => repo(t, { "package.json": JSON.stringify({ devDependencies: { [dep]: "1" } }), "src/a.test.ts": head + body })("src/a.test.ts");
  assert.deepEqual(of("vitest"), [
    "- Run the tests in this file | $ npx vitest run src/a.test.ts",
    "1 Run the tests of “cart” | $ npx vitest run src/a.test.ts -t cart",
    "2 Run “adds (one)” | $ npx vitest run src/a.test.ts -t 'adds \\(one\\)'",
  ]);
  assert.equal(of("jest")[0], "- Run the tests in this file | $ npx jest --runTestsByPath src/a.test.ts");
  assert.equal(of("vitest", 'import { test } from "@playwright/test";\n').at(-1), "3 Run “adds (one)” | $ npx playwright test src/a.test.ts:3");
  assert.equal(of("x", 'import { it } from "node:test";\n').at(-1), "3 Run “adds (one)” | $ node --test '--test-name-pattern=adds \\(one\\)' src/a.test.ts");
});

test("other files, and nothing for what can't be run or would press keys in the terminal", (t) => {
  const own = repo(t, { "package.json": '{"devDependencies":{"tsx":"1"}}', "a.ts": "", "a.mjs": "", "-x.js": "", "Page.tsx": "", "a.d.ts": "", "vite.config.ts": "", "go.py.sh": "", "cmd/main.go": "package main\nfunc main() {}\n", "cmd/a_test.go": "func TestA(t *testing.T) {}\n", Makefile: "V := 1\nbuild: x\n\tgo\n.PHONY: build\n", "a.md": "", "b.test.js": 'test("a\u0003b", 1)\n' });
  assert.deepEqual(["a.ts", "a.mjs", "-x.js", "go.py.sh", "cmd/main.go"].map((p) => own(p)[0]), ["- Run this file | $ npx tsx a.ts", "- Run this file | $ node a.mjs", "- Run this file | $ node ./-x.js", "- Run this file | $ bash go.py.sh", "- Run this program | cmd$ go run ."]);
  assert.deepEqual([own("cmd/a_test.go").at(-1), own("Makefile")], ["1 Run TestA | cmd$ go test -v -run '^TestA$' .", ["2 Run build | $ make build"]]);
  assert.deepEqual(["Page.tsx", "a.d.ts", "vite.config.ts", "a.md"].flatMap(own), []);
  assert.equal(own("b.test.js").length, 1);
  assert.throws(() => playByHand("/nope", "a.mjs", "", "script:x", { pick: () => ({ env: null }) }), /not in the file any more/);
});
