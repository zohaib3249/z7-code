import { test } from "node:test";
import assert from "node:assert/strict";
import type { Checkpoint, Item, Run } from "../../../shared/protocol.ts";
import { jobCard, type JobCard } from "./checked.ts";
import { timeline } from "./timeline.ts";

type CheckpointFile = Checkpoint["files"][number];
const f = (path: string, additions = 1): CheckpointFile => ({ path, kind: "changed", additions, deletions: 0 });
const ran = (command: string, output = "", status: Item["status"] = "completed", more: object = {}, tool = "Bash") => ({ id: command, runId: "1", type: "command", status, parentItemId: null, nativeId: null, payload: { tool, input: { command, ...more }, output, truncated: false } }) as unknown as Item;
const wrote = (path: string) => ({ id: path, runId: "1", type: "file_change", status: "completed", parentItemId: null, nativeId: null, payload: { tool: "Edit", input: { file_path: `/w/repo/${path}` }, output: "", truncated: false } }) as unknown as Item;
const checks = (...items: Item[]) => jobCard(items, [f("src/a.ts")])!.checks.map((c) => `${c.kind} ${c.result}`);

test("a check counts as passed only when that can be seen", () => {
  assert.deepEqual(checks(ran("cd backend && pnpm -s test a.test.ts")), ["tests passed"]);
  assert.deepEqual(checks(ran("npx tsc --noEmit && FOO=1 pnpm run test")), ["tests passed", "types passed"]);
  assert.deepEqual(checks(ran("pnpm test 2>&1 | tail -20")), ["tests unclear"], "the pipe hides how it went");
  assert.deepEqual(checks(ran("pnpm test 2>&1 | tail -20", "ℹ pass 12\nℹ fail 0")), ["tests passed"]);
  assert.deepEqual(checks(ran("pytest -q | tail -3", "2 failed, 10 passed in 1s")), ["tests failed"]);
  assert.deepEqual(checks(ran("uv run pytest || true", "")), ["tests unclear"]);
  assert.deepEqual(checks(ran("go test ./...; echo done", "ok  \tx/y\t0.2s")), ["tests passed"]);
  assert.deepEqual(checks(ran("cargo test", "", "failed")), ["tests failed"]);
  assert.deepEqual(checks(ran("pnpm typecheck && pnpm test", "x", "failed")), ["tests unclear", "types unclear"]);
  assert.deepEqual(checks(ran("pnpm test", "Command running in background with ID: b1", "completed", { run_in_background: true })), ["tests unclear"]);
  assert.deepEqual(checks(ran("pnpm test", "", "completed", { run_in_background: true })), ["tests passed"]);
  assert.deepEqual(checks(ran("pnpm test", "", "running", { run_in_background: true })), ["tests unclear"]);
  assert.deepEqual(checks(ran("npm test", "3 tests failed", "completed", {}, "shell")), ["tests failed"], "another program may not say that a command failed");
  assert.deepEqual(checks(ran("node --test 'src/**/*.test.ts'")), ["tests passed"]);
});

test("words about tests are no tests", () => {
  for (const c of ['git commit -m "pnpm test passes"', "cat > README.md <<'EOF'\npnpm test\nEOF", "echo pnpm test", "pnpm test --help", "# pnpm test", "grep -r 'pytest' ."]) assert.deepEqual(checks(ran(c)), [], c);
});

test("a failure stays until at least the same ran again", () => {
  assert.deepEqual(checks(ran("pnpm test", "", "failed"), ran("pnpm run test")), ["tests passed"]);
  assert.deepEqual(checks(ran("pnpm test a.test.ts", "", "failed"), ran("pnpm test")), ["tests passed"]);
  assert.deepEqual(checks(ran("pnpm test", "", "failed"), ran("pnpm test a.test.ts")), ["tests failed", "tests passed"]);
  assert.deepEqual(checks(ran("pytest", "", "failed"), ran("pytest -k one")), ["tests failed", "tests passed"]);
  assert.deepEqual(checks(ran("cd a && pnpm test", "", "failed"), ran("cd b && pnpm test")), ["tests failed", "tests passed"]);
});

test("what was not tested", () => {
  const missing = (files: CheckpointFile[], ...items: Item[]) => jobCard(items, files)?.missing;
  assert.deepEqual(missing([f("src/a.ts")]), ["No tests were run"]);
  assert.deepEqual(missing([f("src/a.ts")], wrote("src/a.ts"), ran("pnpm test")), []);
  assert.deepEqual(missing([f("src/a.ts")], ran("pnpm test"), wrote("src/a.ts")), ["a.ts changed after the last test"]);
  assert.deepEqual(missing([f("src/a.ts")], ran("vitest run", "No test files found", "failed")), ["No test was found to run"]);
  const look = { ...ran("x"), type: "tool_call", payload: { tool: "mcp__user__look", input: {}, output: "", truncated: false } } as unknown as Item;
  assert.deepEqual(missing([f("src/A.tsx")], ran("pnpm test")), ["Nobody looked at the page"]);
  assert.deepEqual(missing([f("src/A.tsx")], ran("pnpm test"), look), []);
  assert.equal(missing([f("README.md"), f("docs/x.png")]), undefined, "only words: nothing to test");
});

test("where to look first: what can do most harm, then the biggest", () => {
  const first = (...files: CheckpointFile[]) => jobCard([], files)!.first.map((x) => `${x.path} ${x.why}`);
  assert.deepEqual(first(f("a.ts", 90), f("db/migrations/1.sql"), f("pnpm-lock.yaml", 900), f("a.test.ts", 500)), ["db/migrations/1.sql changes the database", "a.ts has the most changes"]);
  assert.deepEqual(first(f("src/author.ts", 5), f("src/auth.ts")), ["src/auth.ts decides who gets in", "src/author.ts has the most changes"]);
  assert.deepEqual(first(f("a.ts")), []);
});

test("the card stands once, under the last change of the job, when all of it is known", () => {
  const run = (id: string, source: string, status = "completed") => ({ id, source, status, undoneAt: null, stopRequestedAt: null, errorText: null, errorClass: null, usage: null, model: null }) as unknown as Run;
  const said = (runId: string) => ({ id: `u${runId}`, runId, type: "user_message", text: "x", status: "completed", parentItemId: null, nativeId: null, payload: {} }) as unknown as Item;
  const after = (runId: string) => ({ runId, kind: "after", files: [f("src/a.ts")] }) as unknown as Checkpoint;
  const cards = (items: Item[], runs: Run[]) => timeline(items, runs, [after("1"), after("2")]).flatMap((r) => (r.kind === "changes" ? [r.card === null || r.card === "coming" ? r.card : r.card.checks.length] : []));
  const items = [said("1"), wrote("src/a.ts"), said("2"), { ...ran("pnpm test"), runId: "2" } as Item];
  assert.deepEqual(cards(items, [run("1", "user"), run("2", "auto")]), [null, 1]);
  assert.deepEqual(cards(items, [run("1", "user"), run("2", "user")]), [0, 1]);
  assert.deepEqual(cards(items, [run("1", "user"), run("2", "auto", "running")]), [null], "it still works");
  assert.deepEqual(cards(items.slice(1), [run("1", "user"), run("2", "auto")]), [null, null], "older steps are not loaded");
});

test("the card of a finished job stays the same while something else is written, and is made anew when its own steps change", () => {
  const run = (id: string, ordinal: number, status = "completed") => ({ id, ordinal, userItemId: `u${id}`, source: "user", status, undoneAt: null, stopRequestedAt: null, errorText: null, errorClass: null, usage: null, model: null }) as unknown as Run;
  const said = (runId: string) => ({ id: `u${runId}`, runId, type: "user_message", text: "x", status: "completed", parentItemId: null, nativeId: null, payload: {} }) as unknown as Item;
  const files = [{ runId: "1", kind: "after", files: [f("src/a.ts")] }] as unknown as Checkpoint[];
  const card = (items: Item[], checkpoints = files) => timeline(items, [run("1", 1), run("2", 2, "running")], checkpoints).flatMap((r) => (r.kind === "changes" ? [r.card] : []))[0] as JobCard;
  const text = (words: string) => ({ ...said("2"), id: "t", type: "assistant_message", text: words, status: "running" }) as Item;
  const [one, test, two] = [said("1"), ran("pnpm test"), said("2")];
  const first = card([one, test, two, text("a")]);
  assert.equal(card([one, test, two, text("ab")]), first);
  assert.equal(card([one, ran("pnpm test", "", "failed"), two]).checks[0]!.result, "failed");
  assert.deepEqual(card([one, two]).missing, ["No tests were run"]);
  assert.equal(card([one, two], [{ runId: "1", kind: "after", files: [f("README.md")] }] as unknown as Checkpoint[]), null);
});

test("of an output that was cut, what all of it said counts", () => {
  const cut = (said: string | null) => ({ ...ran("pnpm test", "the beginning", "completed", {}, "shell"), payload: { tool: "shell", input: { command: "pnpm test; true" }, output: "1 passed", truncated: false, more: true, said } }) as unknown as Item;
  assert.deepEqual([checks(cut("failed")), checks(cut(null)), checks(cut("none"))], [["tests failed"], ["tests unclear"], []]);
});
