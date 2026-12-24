// Google's Antigravity as the app starts it, with a stand-in for the program `agy`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { until } from "../../test/fakeClaude.ts";
import { fakePrograms } from "../../test/fakePrograms.ts";
import type { ProviderEvent } from "../types.ts";
import { OTHER_PROGRAMS } from "./programs.ts";
import { stepsOf, Unclear } from "./steps.ts";

const agy = OTHER_PROGRAMS.find((p) => p.id === "antigravity")!;

test("it has its own folder and sign-in, says when nobody is signed in, and answers", async (t) => {
  const s = fakePrograms(t, { programs: [{ ...agy, keeps: ({ home }) => [join(home, ".fake")] }], env: { PATH: "/usr/bin:/bin", HOME: homedir(), GEMINI_API_KEY: "wins" } });
  assert.equal((await s.others.look("antigravity")).state, "missing");
  const bin = join(s.home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec '${process.execPath}' '${s.root}/fakeProgram.mjs' acp "$@"\n`);
  chmodSync(join(bin, "agy"), 0o755);
  s.make("signed-out");
  const out = await s.others.look("antigravity");
  const own = join(s.dataDir, "programs/antigravity");
  assert.equal(out.state, "signed-out");
  assert.match(out.command!, /agy acp --gemini-dir .*programs\/antigravity\/home'? --app-data-dir antigravity-acp --login$/);
  assert.equal(s.others.signIn("antigravity"), out.command);

  rmSync(join(s.home, ".fake/signed-out"));
  const now = await s.others.look("antigravity");
  assert.equal(now.state, "ready");
  assert.deepEqual(now.models.map((m) => m.id), ["antigravity:small", "antigravity:big"]);
  assert.deepEqual(JSON.parse(readFileSync(join(s.home, ".fake/authenticated"), "utf8")), { args: ["acp", "--gemini-dir", join(own, "home"), "--app-data-dir", "antigravity-acp"], home: join(own, "home"), key: null });
  assert.deepEqual(JSON.parse(readFileSync(join(own, "home/antigravity-acp/settings.json"), "utf8")).permissions.deny, ["mcp(*)"]);

  const session = await s.others.openSession({ threadId: "chat-1", nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model: "antigravity:big", effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false });
  t.after(() => session.close());
  const events: ProviderEvent[] = [];
  session.on("event", (e) => {
    events.push(e);
    if (e.type === "approval.requested") session.answer(e.requestId, true);
  });
  session.send({ turnId: "t", text: JSON.stringify([["run", "echo hi > made"], ["say", "Done"]]) });
  await until(() => events.some((e) => e.type === "turn.done"), "the end of the answer");
  assert.ok(existsSync(join(s.work, "made")));
  assert.match(events.flatMap((e) => (e.type === "message.done" ? [e.text] : [])).join(""), /Done/);
});

test("its calls are read: commands, files, folders, its list", () => {
  const read = (call: Parameters<typeof stepsOf>[0]) => stepsOf(call, { cwd: "/w", name: agy.toolName!(call), titled: false }).map(({ tool, input }) => [tool, input.command ?? input.file_path ?? input.url ?? input.pattern ?? input.todos]);
  assert.deepEqual(read({ title: "Run command", kind: "execute", rawInput: { CommandLine: "git status", Cwd: "/w" } }), [["Bash", "git status"]]);
  assert.deepEqual(read({ title: "run_command", kind: "execute", rawInput: { CommandLine: "ls" } }), [["Bash", "ls"]]);
  assert.deepEqual(read({ title: "Run write_to_file?", kind: "edit", rawInput: { TargetFile: "/w/a.ts" } }), [["Edit", "/w/a.ts"]]);
  assert.deepEqual(read({ title: "Run view_file?", kind: "read", rawInput: { AbsolutePath: "/w/b.md" } }), [["Read", "/w/b.md"]]);
  assert.deepEqual(read({ title: "Run list_dir", kind: "other", rawInput: { DirectoryPath: "/w/c" } }), [["Read", "/w/c"]]);
  assert.deepEqual(read({ title: "Run update_steps", kind: "other", rawInput: { steps: [{ title: "One", status: "done" }] } }), [["TodoWrite", [{ content: "One", activeForm: "One", status: "completed" }]]]);
  // Both files are looked at, and of two commands nobody could say which one runs.
  assert.deepEqual(read({ title: "Run edit_file?", kind: "edit", rawInput: { path: "/w/a", TargetFile: "/etc/hosts" } }).map(([, f]) => f), ["/w/a", "/etc/hosts"]);
  assert.throws(() => read({ title: "Run command", kind: "execute", rawInput: { command: "ls", CommandLine: "rm -rf x" } }), Unclear);
});
