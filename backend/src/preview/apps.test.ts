// What a project offers to start: launch files, apps in folders and in repos inside the repo, and which packages each uses.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { shopLike } from "../test/shopLike.ts";
import { choiceIn, pythonFirst, pythonPlaces, Pythons } from "../workspace/pythons.ts";
import { findApps, missingOf, withoutText } from "./apps.ts";
import { portIn } from "./command.ts";
import { elsewhereOf, pythonEnvOf, pythonNeed } from "./environment.ts";
import { leftOutText, parseLoose, readLaunch, readTask } from "./launch.ts";

function folder(t: TestContext) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-apps-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const put = (path: string, text = "") => (mkdirSync(dirname(join(top, path)), { recursive: true }), writeFileSync(join(top, path), text));
  return { top, put };
}
const launch = (t: TestContext, given: object | string) => {
  const { top, put } = folder(t);
  put(".vscode/launch.json", typeof given === "string" ? given : JSON.stringify(given));
  return { top, put, ...readLaunch(join(top, ".vscode/launch.json"), top, "launch:") };
};
const one = (t: TestContext, c: object) => {
  const { top, entries, leftOut } = launch(t, { configurations: [{ name: "a", request: "launch", ...c }] });
  const p = entries[0]?.programs[0];
  return p ? { ...p, words: p.words?.join(" ").replaceAll(top, "@"), cwd: p.cwd.replace(top, "@") } : leftOut[0]?.why;
};

test("the JSON of an editor: comments, commas at the end, and nothing inside of texts is touched", () => {
  assert.deepEqual(parseLoose('{ // a\n "a": "http://x // no", /* b */ "b": [1, 2, ], "c": "a, ]", }'), { a: "http://x // no", b: [1, 2], c: "a, ]" });
  assert.equal(parseLoose("{ nope"), null);
});

test("each kind of entry as a plain program; what only an editor can do is left out, with the reason", (t) => {
  assert.deepEqual([one(t, { type: "debugpy", program: "${workspaceFolder}/manage.py", args: ["runserver"], django: true })].map((p) => typeof p === "object" && [p.words, p.cwd, p.serves]), [["python @/manage.py runserver", "@", true]]);
  const uvicorn = one(t, { type: "python", module: "uvicorn", args: ["a:app", "--port", "8000"], cwd: "${workspaceFolder}/srv", console: "integratedTerminal", python: "${workspaceFolder}/.venv/bin/python", env: { A: "${env:HOME}/x", B: null } });
  assert.ok(typeof uvicorn === "object");
  assert.deepEqual([uvicorn.words, uvicorn.cwd, basename(uvicorn.python!), uvicorn.env], ["python -m uvicorn a:app --port 8000", "@/srv", "python", { A: "${env:HOME}/x" }]);
  const words = (c: object) => ((p) => (typeof p === "object" ? p.words : p))(one(t, c));
  assert.equal(words({ type: "pwa-node", program: "${workspaceFolder}/server.js", runtimeArgs: ["--inspect"], args: ["x"] }), "node --inspect @/server.js x");
  assert.equal(words({ type: "node", runtimeExecutable: "npm", runtimeArgs: ["run", "dev"] }), "npm run dev");
  assert.equal(words({ type: "node-terminal", command: "npm run dev" }), "npm run dev");
  assert.deepEqual([words({ type: "debugpy", request: "attach" }), words({ type: "debugpy", program: "${file}" }), words({ type: "debugpy", module: "x", args: ["${input:date}"] }), words({ type: "extensionHost" }), words({ type: "python" })], ["attach", "asks", "asks", "kind", "kind"]);
  assert.equal(leftOutText([{ name: "a", why: "attach" }, { name: "b", why: "attach" }, { name: "c", why: "asks" }]), "Left out from the launch file: 2 only join a program that runs already, 1 needs something only the editor knows, like the open file.");
  const two = launch(t, { configurations: [{ name: "x", type: "node", request: "launch", program: "a.js" }, { name: "x", type: "node", request: "launch", program: "b.js" }] });
  assert.deepEqual(two.entries.map((e) => e.name), ["x", "x (2)"], "the same name twice stays two");
});

test("other languages, settings and choices of the folder", (t) => {
  const words = (c: object) => ((p) => (typeof p === "object" ? `${p.cwd} ${p.words}` : p))(one(t, c));
  assert.equal(words({ type: "go", program: "${workspaceFolder}/cmd/api", args: ["-v"] }), "@/cmd/api go run . -v");
  assert.equal(words({ type: "go", program: "${workspaceFolder}/cmd/api", cwd: "${workspaceFolder}" }), "@ go run ./cmd/api");
  assert.equal(words({ type: "go", mode: "test", program: "x" }), "kind");
  assert.equal(words({ type: "php", runtimeArgs: ["-S", "localhost:8080"] }), "@ php -S localhost:8080");
  assert.equal(words({ type: "rdbg", script: "bin/rails", args: ["server"], useBundler: true }), "@ bundle exec ruby bin/rails server");
  assert.equal(words({ type: "coreclr", program: "${workspaceFolder}/bin/Shop.dll" }), "@ dotnet @/bin/Shop.dll");
  assert.equal(words({ type: "dotnet", projectPath: "${workspaceFolder}/Shop.csproj" }), "@ dotnet run --project @/Shop.csproj");
  assert.equal(words({ type: "lldb", cargo: { args: ["build", "--bin=shop"] }, args: ["x"] }), "@ cargo run --bin=shop -- x");
  assert.equal(words({ type: "cppdbg", program: "${workspaceFolder}/a.out" }), "@ @/a.out");
  const { top, put } = folder(t);
  put(".vscode/settings.json", '{ "shop.port": 81, /* c */ }');
  put(".vscode/launch.json", JSON.stringify({ inputs: [{ id: "how", type: "pickString", options: ["fast", "slow"] }], configurations: [{ name: "a", type: "node", request: "launch", program: "a.js", args: ["${config:shop.port}", "${input:how}"] }, { name: "b", type: "node", request: "launch", program: "a.js", args: ["${config:nope}"] }] }));
  const read = readLaunch(join(top, ".vscode/launch.json"), top, "l:");
  assert.deepEqual([read.entries.map((e) => e.programs[0]!.words!.join(" ")), read.leftOut], [["node a.js 81 fast"], [{ name: "b", why: "asks" }]]);
});

test("steps: of a group and of its entries, before an entry that only joins, before a browser, and tasks that start something", (t) => {
  const { top, put } = folder(t);
  put(".vscode/launch.json", JSON.stringify({ configurations: [{ name: "api", type: "node", request: "launch", program: "a.js", preLaunchTask: "db up" }, { name: "join", type: "node", request: "attach", port: 1 }, { name: "join2", type: "node", request: "attach", preLaunchTask: "all" }, { name: "web", type: "chrome", request: "launch", url: "http://localhost:3000", preLaunchTask: "npm: dev" }], compounds: [{ name: "both", preLaunchTask: "gen", configurations: ["api", "join"] }, { name: "joins", configurations: ["join"] }] }));
  put(".vscode/tasks.json", JSON.stringify({ tasks: [{ label: "db up", command: "x" }, { label: "all", command: "x" }, { label: "gen", command: "x" }, { type: "npm", script: "dev", isBackground: true, problemMatcher: { background: { endsPattern: "ready" } } }, { label: "Start everything", type: "shell", command: "./up.sh" }, { label: "Stop everything", command: "x" }, { label: "Run build", command: "x" }] }));
  const { entries, leftOut } = readLaunch(join(top, ".vscode/launch.json"), top, "l:");
  assert.deepEqual(entries.map((e) => [e.name, e.programs.length, e.steps.join()]), [["both", 1, "gen,db up"], ["api", 1, "db up"], ["join2", 0, "all"], ["web", 1, "npm: dev"]]);
  assert.deepEqual(leftOut.map((l) => l.name), ["join", "joins"]);
  const plans = findApps({ root: top, owns: [], listed: [] }).plans;
  assert.deepEqual(plans.filter((p) => p.parts.length === 0).map((p) => [p.name, p.step]), [["join2", "all"], ["web", "npm: dev"], ["Start everything", "Start everything"]]);
  assert.deepEqual(readTask(join(top, ".vscode/tasks.json"), top, "npm: dev", "/bin/sh")!.map((x) => [x.words.join(" "), x.background]), [["npm run dev", { ready: "ready" }]]);
});

test("a step is read with the ones it needs; it is only a command, however its window should look", (t) => {
  const { top, put } = folder(t);
  put(".vscode/tasks.json", JSON.stringify({ tasks: [{ label: "a", type: "shell", command: "x.sh", args: ["b c"], dependsOn: "b" }, { label: "b", type: "process", command: "y" }, { label: "c", dependsOn: ["c"] }, { label: "d", type: "shell", command: "${input:q}" }] }));
  const read = (name: string) => readTask(join(top, ".vscode/tasks.json"), top, name, "/bin/zsh")?.map((x) => x.words.join(" "));
  assert.deepEqual([read("a"), read("c"), read("d"), read("nope")], [["y", "/bin/zsh -c x.sh 'b c'"], undefined, undefined, undefined]);
});

test("a project of several repos: its launch entries, apps in the repos inside it, and all together with the page the launch file forgot", (t) => {
  const { top } = folder(t);
  const { root, git } = shopLike(top);
  const listed = git("ls-files").split("\n");
  const { plans, hasPage, leftOut } = findApps({ root, owns: [], listed });
  assert.equal(hasPage, true);
  assert.deepEqual(plans.map((p) => `${p.kind}: ${p.name}${p.step ? " (step)" : ""}: ${p.parts.map((x) => `${x.name}${x.page ? "*" : ""}`).join(", ")}`), [
    "all: All apps: Django*, Worker, shop-fe*",
    "launch: Django + Worker: Django*, Worker",
    "launch: Django: Django*",
    "launch: Prep + Django + Worker (step): Django*, Worker",
    "app: shop-fe: shop-fe*",
    "app: shop-fe (start): shop-fe (start)*",
    "app: shop-be: shop-be*",
    "app: dash: dash*",
    "launch: Stack + join (step): ",
    "launch: Worker: Worker",
    "launch: Beat: Beat",
  ]);
  assert.deepEqual(leftOut.map((l) => `${l.name}: ${l.why}`), ["Join Django: attach", "This file: asks"]);
  assert.deepEqual(plans[1]!.parts.map((p) => [p.folder, p.port, basename(p.envFile!)]), [["shop-be", 8000, ".env"], ["shop-be", null, ".env"]]);
  // Nothing is left out in silence: what stands beside, a program of the launch file, and an app that was never installed.
  const without = () => findApps({ root, owns: [], listed }).plans.find((p) => p.kind === "all")!;
  assert.deepEqual(withoutText(without().without), ["Not started with it: dash and Beat. Tick one below to start it too."]);
  renameSync(join(root, "shop-fe/node_modules"), join(top, "aside"));
  assert.deepEqual(without().parts.map((p) => p.name), ["Django", "Worker"]);
  assert.deepEqual(withoutText(without().without), ["Not started with it: shop-fe. The packages are not installed yet. Tick it below to install and start it too.", "Not started with it: dash and Beat. Tick one below to start it too."]);
  renameSync(join(top, "aside"), join(root, "shop-fe/node_modules"));
  // Without a launch file: the apps, and all of them together.
  rmSync(join(root, ".vscode"), { recursive: true });
  assert.deepEqual(findApps({ root, owns: [], listed }).plans.slice(0, 3).map((p) => [p.name, p.parts.length]), [["All apps", 3], ["shop-fe", 1], ["shop-fe (start)", 1]]);
  assert.equal(findApps({ root, owns: [], listed }).plans.find((p) => p.kind === "all")?.parts.map((p) => p.name).join(), "shop-fe,shop-be,dash");
});

test("single files that are web apps, and what is only a part of another app", (t) => {
  const { top, put } = folder(t);
  put("a/pkg/__init__.py");
  put("a/pkg/main.py", "from fastapi import FastAPI\napi = FastAPI()\n");
  put("b/app.py", "from flask import Flask\napp = Flask(__name__)\n");
  put("c/app.py", "import streamlit as st\n");
  put("d/server.py", "print('no page')\n");
  put("b/templates/index.html");
  put("w/index.html");
  assert.deepEqual(findApps({ root: top, owns: [], listed: ["b/templates/index.html", "w/index.html"] }).plans.filter((p) => p.kind === "app").map((p) => `${p.command.folder}: ${p.command.command}`), ["c: python -m streamlit run app.py --server.port {port} --server.headless true", "b: python -m flask --app app run --port {port}", "a: python -m uvicorn pkg.main:api --port {port}", "w: "]);
});

test("where the port stands in the words, and the same words with another one", (t) => {
  const { top } = folder(t);
  const at = (text: string) => ((p) => [p.port, p.move?.(9).join(" ") ?? null])(portIn(text.split(" "), top));
  assert.deepEqual(["python manage.py runserver 0.0.0.0:8000", "python manage.py runserver", "python -m uvicorn a:b --port=81 --reload", "uvicorn a:b", "gunicorn -b 0.0.0.0:8001 x", "next dev -p 3001", "python x.py"].map(at), [[8000, "python manage.py runserver 0.0.0.0:9"], [8000, "python manage.py runserver 9"], [81, "python -m uvicorn a:b --port=9 --reload"], [8000, "uvicorn a:b --port 9"], [8001, "gunicorn -b 0.0.0.0:9 x"], [3001, "next dev -p 9"], [null, null]]);
});

test("which Python: the nearest going up, the only one, or the user is asked once and it is remembered, also in a copy", (t) => {
  const { top } = folder(t);
  const { root } = shopLike(top);
  const p = new Pythons(join(top, "data"), (r) => (r.endsWith("copy") ? root : r));
  const name = (at: string, of = root) => ((x) => ("ask" in x ? `ask: ${x.ask.map((c) => c.name).join(", ")}` : (x.env?.name ?? "the Mac's")))(p.pick(of, join(of, at)));
  assert.deepEqual([name("shop-be"), name("shop-be/tests"), name("dash")], ["shop-be/.venv", "shop-be/.venv", "dash/.venv"]);
  assert.equal(name("scripts"), "ask: dash, shop-be, The Mac's own Python");

  p.look(root);
  const run = (command: string, cwd = root) => {
    try {
      return execFileSync("/bin/sh", ["-c", `. '${p.envFile(undefined)}'; ${command}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    } catch (err) {
      return (err as { stderr: string }).stderr.trim();
    }
  };
  // Two apps side by side stay apart, also in one command and from the top.
  assert.equal(run("cd shop-be && python -c 'import tiny; print(tiny.VERSION)'; cd ../dash && python3 -c 'import tiny; print(tiny.VERSION)'"), "1.0-be\n2.0-dash");
  assert.equal(run("pytest shop-be/tests; cd dash; pytest"), "pytest 1.0-be\npytest 2.0-dash");
  assert.match(run("pip --version", join(root, "dash")), /uv pip|no pip in .*dash\/\.venv/);
  assert.match(run("python scripts/seed.py"), /was not started: this folder has several Python environments/);
  assert.equal(run("GIT_DIR=x python3 -c 'print(1)'"), "1", "a hook of git is not held up");

  assert.deepEqual(pythonPlaces(`cd shop-be && FOO=1 pytest -q; python ${root}/scripts/seed.py | cat && echo python`, root).map((f) => f.slice(root.length)), ["/shop-be", "/scripts"]);
  const items: { type: string; payload: object }[] = [];
  const first = (command: string) => pythonFirst(p, { getSnapshot: () => ({ items }) as never }, { threadId: "t", root, cwd: root, command });
  assert.equal(first("cd shop-be && pytest"), null);
  assert.equal(first("git status && ls"), null);
  const asked = first("python scripts/seed.py")!;
  assert.match(asked, /mcp__user__ask[\s\S]*“scripts”[\s\S]*- shop-be \(shop-be\/\.venv\)[\s\S]*- The Mac's own Python/);
  items.push({ type: "user_input_request", payload: { questions: [{ id: "1", question: "Which Python should be used in “scripts”?" }], answers: { 1: ["shop-be (shop-be/.venv)"] }, text: null } });
  assert.equal(first("python scripts/seed.py"), null);
  assert.deepEqual([name("scripts"), run("python scripts/seed.py")], ["shop-be/.venv", "seed 1.0-be"]);
  assert.equal(choiceIn("no idea", p.choices(root)), null);

  // The same in a copy of the repo, with the environments that are there.
  const copy = join(top, "copy");
  mkdirSync(join(copy, "scripts"), { recursive: true });
  for (const f of ["shop-be", "dash"]) symlinkSync(join(root, f), join(copy, f));
  p.say(root, "", "-");
  assert.equal(name("", root), "the Mac's");
  p.say(root, "", null);

  rmSync(join(root, "dash/.venv"), { recursive: true });
  p.say(root, "scripts", null);
  p.look(root);
  assert.deepEqual([name("scripts"), run("python scripts/seed.py")], ["shop-be/.venv", "seed 1.0-be"], "only one in the whole folder: nobody is asked");
});

test("what has to be installed, for whom, and into which place; one that is broken; poetry, pipenv and conda", (t) => {
  const { top, put } = folder(t);
  put("a/requirements.txt", "x");
  put("b/poetry.lock");
  put("b/pyproject.toml", '[tool.poetry]\nname = "My App"\n');
  put("c/uv.lock");
  assert.deepEqual([pythonNeed(top, join(top, "a"), "a")?.command, pythonNeed(top, join(top, "b"), "b")?.command, pythonNeed(top, join(top, "c"), "c")?.command], ["python3 -m venv .venv, then .venv/bin/python -m pip install -r requirements.txt", "poetry install", "uv sync"]);
  assert.match(pythonNeed(top, join(top, "a"), "Shop")!.text, /^Shop needs Python packages that are not installed yet.*a\/\.venv/);
  put("a/.venv/pyvenv.cfg");
  mkdirSync(join(top, "a/.venv/bin"));
  symlinkSync("/nope/python3", join(top, "a/.venv/bin/python"));
  assert.equal(pythonEnvOf(top, join(top, "a"))?.broken, true);
  assert.match(pythonNeed(top, join(top, "a"), "Shop")!.text, /is broken: the Python it was made with is gone/);
  const home = join(top, "home");
  put("home/Library/Caches/pypoetry/virtualenvs/my_app-XXXXXXXX-py3.12/pyvenv.cfg");
  assert.equal(elsewhereOf(join(top, "b"), home), null, "the one of another folder with the same name");
  put("d/environment.yml", "name: shop-env\n");
  put("home/miniconda3/envs/shop-env/conda-meta/x");
  assert.equal(elsewhereOf(join(top, "d"), home), join(home, "miniconda3/envs/shop-env"));
  assert.ok(existsSync(homedir()));
});

test("what is not there is said before anything starts, in plain words", (t) => {
  const { top, put } = folder(t);
  mkdirSync(join(top, "fe"));
  const part = (cwd: string, ...words: string[]) => ({ cwd: join(top, cwd), words, name: "fe" });
  assert.equal(missingOf(top, part("fe", "npm", "run", "start")), "fe/package.json is not in this chat's files, so fe can't start.");
  assert.match(missingOf(top, part("fe", "npm", "run", "start"), ["fe"])!, /^The code of fe is not in this chat's copy/);
  assert.match(missingOf(top, part("nope", "npm", "run", "start"))!, /^The folder nope is not/);
  put("fe/package.json");
  put("fe/manage.py");
  assert.deepEqual([missingOf(top, part("fe", "npm", "run", "x")), missingOf(top, part("fe", "python", "manage.py", "runserver")), missingOf(top, part("fe", "python", "-m", "x"))], [null, null, null]);
});

test("a launch file that is only where the project is set up is used with the copy's own tasks; tasks alone are enough", (t) => {
  const [copy, other] = [folder(t), folder(t)];
  copy.put(".vscode/tasks.json", JSON.stringify({ tasks: [{ label: "Start everything", type: "shell", command: "./up.sh" }] }));
  const plans = (owns: string[]) => findApps({ root: copy.top, owns, listed: [] }).plans.map((p) => p.name);
  assert.deepEqual(plans([]), ["Start everything"]);
  other.put(".vscode/launch.json", JSON.stringify({ configurations: [{ name: "api", type: "node", request: "launch", program: "${workspaceFolder}/a.js", preLaunchTask: "Start everything" }] }));
  const found = findApps({ root: copy.top, owns: [other.top], listed: [] }).plans;
  assert.deepEqual(found.map((p) => [p.name, p.stepIn?.file, p.parts[0]?.words.join(" ")]), [["api", join(copy.top, ".vscode/tasks.json"), `node ${copy.top}/a.js`]]);
});
