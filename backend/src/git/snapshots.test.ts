// What changed in a chat's folder, taking an answer's changes back, comments on lines, and looking at the files.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChangeList, FileDiff } from "../../../shared/work.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { seedProject, seedThread } from "../test/fixtures.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { filesOf } from "./snapshots.ts";

const TEN = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

async function setup(t: TestContext, files: Record<string, string> = { "a.txt": TEN, "b.txt": "b\n" }) {
  const s = await startTestServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-snap-")));
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (name: string, text: string | Buffer) => {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  runGit(dir, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) write(name, text);
  runGit(dir, "add", "-A");
  runGit(dir, "commit", "-q", "-m", "first");
  const project = seedProject(s.store);
  const newChat = () => seedThread(s.store, { projectId: project.id, workspaceKind: "existing", worktreePath: dir, runtimeMode: "auto-accept-edits" }).id;
  const threadId = newChat();
  let n = 0;
  /** One answer that does `work` to the folder. */
  const answer = async (text: string, work: () => void, to = threadId) => {
    const { runId } = await s.runs.dispatch({ commandId: `c${++n}`, threadId: to, text });
    const session = await s.provider.answering(text);
    const prompt = session.current!.text;
    work();
    session.complete("done", `m${n}`);
    await until(() => s.store.getRun(runId)!.completedAt !== null, "the end", 5000);
    return { runId, prompt };
  };
  const undo = (runId: string, opts: { back?: boolean; overlap?: "ask" | "keep" | "undo" } = {}) => s.work.snapshots.undo(threadId, runId, { back: false, overlap: "ask", ...opts });
  const diff = (list: ChangeList, path: string) => s.work.snapshots.file(threadId, list.version, path, list.files.find((f) => f.path === path)?.from ?? null);
  return { ...s, snapshots: s.work.snapshots, dir, write, read, threadId, newChat, answer, undo, diff };
}
const lines = (d: FileDiff) => (d.state === "lines" ? d.lines.map((l) => `${l.old ?? "-"} ${l.now ?? "-"} ${l.kind} ${l.text}`) : d.state);

test("changes: new, deleted, moved, changed, binary and odd names; the user's index stays as it was", async (t) => {
  const s = await setup(t, { "a.txt": TEN, "gone.txt": "x\ny\n", "old name.txt": TEN.toUpperCase(), "p.bin": "a\0b" });
  assert.deepEqual([(await s.snapshots.list(s.threadId)).files, (await s.snapshots.list(s.threadId)).state], [[], "ready"]);
  s.write("a.txt", TEN.replace("line 2\n", "line two\nmore\n"));
  rmSync(join(s.dir, "gone.txt"));
  renameSync(join(s.dir, "old name.txt"), join(s.dir, "new name.txt"));
  s.write("sub/ünï\tcode\n.txt", "hi\n");
  s.write("-dash.txt", "d");
  s.write("p.bin", Buffer.from([0, 1, 2]));
  s.write("node_modules/x.js", "x");
  s.write(".gitignore", "node_modules\n");
  runGit(s.dir, "add", "a.txt");
  const staged = runGit(s.dir, "status", "--porcelain");
  const list = await s.snapshots.list(s.threadId);
  assert.deepEqual(
    list.files.map((f) => [f.path, f.kind, f.from, f.additions, f.deletions, f.binary]),
    [
      ["-dash.txt", "new", null, 1, 0, false],
      [".gitignore", "new", null, 1, 0, false],
      ["a.txt", "changed", null, 2, 1, false],
      ["gone.txt", "deleted", null, 0, 2, false],
      ["new name.txt", "moved", "old name.txt", 0, 0, false],
      ["p.bin", "changed", null, 0, 0, true],
      ["sub/ünï\tcode\n.txt", "new", null, 1, 0, false],
    ],
  );
  assert.deepEqual([list.additions, list.deletions, list.more], [5, 3, 0]);
  assert.equal(runGit(s.dir, "status", "--porcelain"), staged);
  assert.deepEqual(lines(await s.diff(list, "a.txt")).slice(0, 5), ["1 1 same line 1", "2 - del line 2", "- 2 add line two", "- 3 add more", "3 4 same line 3"]);
  assert.deepEqual(lines(await s.diff(list, "-dash.txt")), ["- 1 add d"]);
  assert.deepEqual(lines(await s.diff(list, "sub/ünï\tcode\n.txt")), ["- 1 add hi"]);
  assert.deepEqual([lines(await s.diff(list, "p.bin")), lines(await s.diff(list, "new name.txt"))], ["binary", "same"]);
  // Later changes don't mix into a list that is on the screen.
  s.write("a.txt", "all new\n");
  assert.equal(lines(await s.diff(list, "a.txt"))[2], "- 2 add line two");
  await assert.rejects(s.snapshots.file(s.threadId, "nonsense", "a.txt", null), /no longer there/);
});

test("what other repos are checked for: every changed text file, never a secret one", async (t) => {
  const s = await setup(t, { "a.txt": TEN, "gone.txt": "x\n" });
  s.write("a.txt", TEN.replace("line 2\n", "line two\n"));
  s.write("a dir/ü.txt", "+++ b/not-a-file\n");
  s.write(".env", "KEY=1\n");
  rmSync(join(s.dir, "gone.txt"));
  const { version } = await s.snapshots.list(s.threadId);
  const found = await s.snapshots.patches(s.threadId, version);
  assert.deepEqual(found.map((f) => f.path).sort(), ["a dir/ü.txt", "a.txt", "gone.txt"]);
  assert.match(found.find((f) => f.path === "a.txt")!.patch, /^\+line two$/m);
  assert.deepEqual(await s.snapshots.patches(s.threadId, "nonsense"), []);
});

test("changes: commits of the branch count too; a repo without a commit; a folder that is gone", async (t) => {
  const s = await setup(t);
  s.write("b.txt", "bb\n");
  runGit(s.dir, "commit", "-qam", "second");
  // The user's own folder: only what is not committed.
  assert.equal((await s.snapshots.list(s.threadId)).files.length, 0);
  rmSync(join(s.dir, ".git"), { recursive: true });
  runGit(s.dir, "init", "-q");
  assert.deepEqual((await s.snapshots.list(s.threadId)).files.map((f) => f.kind), ["new", "new"]);
  rmSync(s.dir, { recursive: true });
  assert.equal((await s.snapshots.list(s.threadId)).state, "missing");
});

test("changes: huge and very many files stay quick to show; what is in secret files never is", async (t) => {
  const s = await setup(t, { "a.txt": "a\n", "config/.env.production": "KEY=1\n" });
  s.write("huge.txt", "x".repeat(99) + "\n" + "some words\n".repeat(600_000));
  s.write("long.txt", "line\n".repeat(5000));
  for (let i = 0; i < 1500; i++) s.write(`many/f${i}.txt`, "1\n");
  s.write(".env", "TOKEN=abc\n");
  s.write("config/.env.production", "KEY=2\n");
  const list = await s.snapshots.list(s.threadId);
  assert.deepEqual([list.files.length, list.more], [1000, 503]);
  assert.deepEqual(list.files.filter((f) => f.secret).map((f) => f.path), ["config/.env.production"], "a new secret file isn't even looked at");
  assert.equal(lines(await s.diff(list, "config/.env.production")), "secret");
  assert.equal(lines(await s.diff(list, "huge.txt")), "huge");
  const long = await s.diff(list, "long.txt");
  assert.ok(long.state === "lines" && long.lines.length === 3000 && long.more === 2000);
  const { runId } = await s.answer("go", () => {});
  assert.equal(runGit(s.dir, "ls-tree", "-r", "--name-only", s.store.getRun(runId)!.checkpointAfter!).includes("\n.env\n"), false);
});

test("changes asked for while a list is being made: one more list answers them all, with what is there now", async (t) => {
  const s = await setup(t);
  const first = s.snapshots.list(s.threadId);
  await new Promise((r) => setTimeout(r, 5));
  const second = s.snapshots.list(s.threadId);
  s.write("late.txt", "x\n");
  const third = s.snapshots.list(s.threadId);
  await first;
  const [b, c] = await Promise.all([second, third]);
  assert.deepEqual(b.files.map((f) => f.path), ["late.txt"]);
  assert.equal(b.files, c.files);
});

test("two chats in one folder are named to each other", async (t) => {
  const s = await setup(t);
  const other = s.newChat();
  assert.deepEqual((await s.snapshots.list(s.threadId)).others.map((o) => [o.id, o.working]), [[other, false]]);
});

test("git's list: a file name can hold anything", () => {
  assert.deepEqual(filesOf(":100644 100644 aa bb R100\0a\0b\0" + "3\t-\t\0a\0b\0").map((f) => [f.path, f.from, f.kind]), [["b", "a", "moved"]]);
  assert.deepEqual(filesOf(""), []);
});

test("undo takes back one answer and keeps what came later; it can be put back; Claude is told", async (t) => {
  const s = await setup(t);
  const one = await s.answer("one", () => {
    s.write("a.txt", TEN.replace("line 2\n", "line two\n"));
    s.write("new.txt", "new\n");
    rmSync(join(s.dir, "b.txt"));
  });
  const after = s.store.getSnapshot(s.threadId)!.checkpoints.find((c) => c.runId === one.runId && c.kind === "after")!;
  assert.deepEqual(after.files.map((f) => [f.path, f.kind, f.additions, f.deletions]), [["a.txt", "changed", 1, 1], ["b.txt", "deleted", 0, 1], ["new.txt", "new", 1, 0]]);
  s.write("a.txt", s.read("a.txt").replace("line 25\n", "by hand\n"));
  s.write("mine.txt", "mine\n");

  assert.deepEqual(await s.undo(one.runId), { done: true, overlaps: [], files: 3 });
  assert.deepEqual([s.read("a.txt"), s.read("b.txt"), s.read("mine.txt"), existsSync(join(s.dir, "new.txt"))], [TEN.replace("line 25\n", "by hand\n"), "b\n", "mine\n", false]);
  assert.ok(s.store.getRun(one.runId)!.undoneAt);
  assert.deepEqual(await s.undo(one.runId), { done: true, overlaps: [], files: 0 }, "twice is fine");

  assert.equal((await s.undo(one.runId, { back: true })).files, 3);
  assert.deepEqual([s.read("new.txt"), existsSync(join(s.dir, "b.txt")), s.store.getRun(one.runId)!.undoneAt], ["new\n", false, null]);
  await s.undo(one.runId);
  const two = await s.answer("two", () => {});
  assert.match(two.prompt, /took back the file changes you made for "one"[\s\S]*two$/);
  assert.equal((await s.answer("three", () => {})).prompt, "three", "said once");
});

test("undo asks where the same lines changed again: keep them, or undo these too", async (t) => {
  const s = await setup(t);
  const edit = (from: string, to: string) => s.write("a.txt", s.read("a.txt").replace(from, to));
  const one = await s.answer("one", () => {
    edit("line 2\n", "line two\n");
    s.write("b.txt", "claude\n");
  });
  edit("line two\n", "line zwei\n");
  assert.deepEqual(await s.undo(one.runId), { done: false, overlaps: ["a.txt"], files: 0 });
  assert.deepEqual([s.read("b.txt"), s.store.getRun(one.runId)!.undoneAt], ["claude\n", null], "nothing changed yet");
  assert.deepEqual(await s.undo(one.runId, { overlap: "keep" }), { done: true, overlaps: [], files: 1 });
  assert.match(s.read("a.txt"), /line zwei/);
  assert.equal(s.read("b.txt"), "b\n");

  s.write("a.txt", TEN);
  const two = await s.answer("two", () => edit("line 2\n", "line two\n"));
  edit("line two\n", "line zwei\n");
  await s.undo(two.runId, { overlap: "undo" });
  assert.equal(s.read("a.txt"), TEN);

  const three = await s.answer("three", () => edit("line 3\n", "drei\n"));
  rmSync(join(s.dir, "a.txt"));
  assert.deepEqual((await s.undo(three.runId)).overlaps, ["a.txt"]);
  await s.undo(three.runId, { overlap: "keep" });
  assert.equal(existsSync(join(s.dir, "a.txt")), false);
});

test("undo: commits stay; not while Claude works in the folder; not without how it was before", async (t) => {
  const s = await setup(t);
  const one = await s.answer("one", () => {
    s.write("b.txt", "claude\n");
    runGit(s.dir, "commit", "-qam", "claude's");
  });
  await s.undo(one.runId);
  assert.deepEqual([s.read("b.txt"), runGit(s.dir, "log", "--format=%s").trim(), runGit(s.dir, "status", "--porcelain").trim()], ["b\n", "claude's\nfirst", "M b.txt"]);
  await s.runs.dispatch({ commandId: "busy", threadId: s.threadId, text: "busy" });
  const session = await s.provider.answering("busy");
  await assert.rejects(s.runs.alone(s.dir, () => s.undo(one.runId, { back: true })), /right now/);
  session.complete("ok", "mb");
  await until(() => s.store.getThread(s.threadId)!.runState === "finished", "the end");
  s.store.db.prepare("UPDATE runs SET checkpoint_before = NULL WHERE id = ?").run(one.runId);
  await assert.rejects(s.undo(one.runId, { back: true }), /was not kept/);
  await s.snapshots.forget(s.threadId, s.dir);
  assert.equal(runGit(s.dir, "for-each-ref", "refs/z7"), "");
});

test("a folder that is no git repo, or can't be read: Claude answers all the same", async (t) => {
  const s = await setup(t);
  rmSync(join(s.dir, ".git"), { recursive: true });
  const { runId } = await s.answer("go", () => {});
  assert.deepEqual([s.store.getRun(runId)!.status, s.store.getRun(runId)!.checkpointBefore], ["completed", null]);
  assert.equal((await s.snapshots.list(s.threadId)).state, "plain");
});

test("steps show how many lines changed while each was the current one", async (t) => {
  const s = await setup(t);
  const { runId } = await s.runs.dispatch({ commandId: "x", threadId: s.threadId, text: "steps" });
  const session = await s.provider.answering("steps");
  let n = 0;
  const call = async (name: string, input: Record<string, unknown>, data?: unknown) => {
    const toolUseId = `t${++n}`;
    session.emit("event", { type: "tool.started", toolUseId, name, input });
    session.emit("event", { type: "tool.done", toolUseId, output: "ok", isError: false, ...(data ? { data } : {}) });
    // It counts beside the work, one look at the folder after the other. A slow computer is still at it after any fixed time.
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 50)).then(() => s.snapshots.treeOf(s.dir));
  };
  const steps = () => s.store.getSnapshot(s.threadId)!.items.filter((i) => i.type === "todo_list").map((i) => i.payload);
  await call("TaskCreate", { subject: "Write it", description: "" }, { task: { id: "1", subject: "Write it" } });
  await call("TaskCreate", { subject: "Test it", description: "" }, { task: { id: "2", subject: "Test it" } });
  await call("TaskUpdate", { taskId: "1", status: "in_progress" });
  s.write("c.txt", "1\n2\n3\n");
  await call("Write", { file_path: join(s.dir, "c.txt") });
  await call("TaskUpdate", { taskId: "1", status: "completed" });
  await call("TaskUpdate", { taskId: "2", status: "in_progress" });
  s.write("b.txt", "B\n");
  session.complete("done");
  await until(() => s.store.getRun(runId)!.completedAt !== null, "the end");
  assert.deepEqual(steps(), [{ todos: [{ id: "1", text: "Write it", status: "completed", lines: 3 }, { id: "2", text: "Test it", status: "in_progress", lines: 2 }] }]);

  // The next message goes on with what is left.
  await s.runs.dispatch({ commandId: "y", threadId: s.threadId, text: "on" });
  const next = await s.provider.answering("on");
  next.emit("event", { type: "tool.started", toolUseId: "z", name: "TaskUpdate", input: { taskId: "2", status: "completed" } });
  next.emit("event", { type: "tool.done", toolUseId: "z", output: "ok", isError: false });
  assert.deepEqual((steps().at(-1) as { todos: { text: string; status: string }[] }).todos.map((x) => [x.text, x.status]), [["Write it", "completed"], ["Test it", "completed"]]);
  next.complete("ok", "m9");
});

test("comments on lines wait in the chat, go along with one message, and come back when it is taken out of the line", async (t) => {
  const s = await setup(t);
  const { comments } = s.work;
  const one = { id: "k1", path: "a.txt", side: "now" as const, line: 2, code: "line 2", text: "Why?" };
  comments.save(s.threadId, one);
  comments.save(s.threadId, { ...one, text: "Why two?" });
  comments.save(s.threadId, { ...one, id: "k2", side: "old", line: 9, code: "line 9", text: "Keep\nthis" });
  assert.deepEqual(comments.list(s.threadId).map((c) => c.text), ["Why two?", "Keep\nthis"]);
  assert.throws(() => comments.save(s.threadId, { ...one, text: " " }), /Write your comment/);
  await s.runs.dispatch({ commandId: "c", threadId: s.threadId, text: "", comments: comments.take(s.threadId, ["k1", "k2"]) }).then(({ runId }) => comments.sent(["k1", "k2"], runId));
  const session = await s.provider.answering("");
  assert.match(session.current!.text, /"a.txt", line 2: "line 2"\n {2}Why two\?\n- "a.txt", line 9 \(as it was before the change\): "line 9"\n {2}Keep\n {2}this/);
  assert.deepEqual(comments.list(s.threadId), []);
  assert.throws(() => comments.save(s.threadId, one), /sent already/);
  assert.throws(() => comments.take(s.newChat(), ["k1"]), /removed meanwhile/);
  comments.save(s.threadId, { ...one, id: "k3" });
  const { runId } = await s.runs.dispatch({ commandId: "d", threadId: s.threadId, text: "later", comments: comments.take(s.threadId, ["k3"]) });
  comments.sent(["k3"], runId);
  await s.runs.changeWaiting(s.threadId, runId, null);
  comments.back(runId);
  assert.deepEqual(comments.list(s.threadId).map((c) => c.id), ["k3"]);
  session.complete("ok");
});

test("files: folders first, ignored ones hidden until asked for, secret ones listed but never opened", async (t) => {
  const s = await setup(t, { "a.txt": "a\n", "src/b.ts": "export const b = 1;\n", ".gitignore": "node_modules\n.env\n" });
  s.write("node_modules/x/index.js", "x");
  s.write(".env", "TOKEN=1");
  s.write("untracked.md", "# hi");
  const { files } = s.work;
  const top = await files.list(s.threadId, "", false);
  assert.deepEqual([top.rows.map((r) => [r.name, r.kind, r.secret]), top.hidden], [[["src", "folder", false], [".env", "file", true], [".gitignore", "file", false], ["a.txt", "file", false], ["untracked.md", "file", false]], 1]);
  assert.deepEqual((await files.list(s.threadId, "", true)).rows.filter((r) => r.ignored).map((r) => r.name), ["node_modules", ".env"]);
  assert.deepEqual((await files.list(s.threadId, "node_modules/x", true)).rows.map((r) => r.path), ["node_modules/x/index.js"]);
  assert.deepEqual((await files.list(s.threadId, "src", false)).rows.map((r) => r.path), ["src/b.ts"]);
  assert.equal(files.read(s.threadId, ".env").state, "secret");
  const b = files.read(s.threadId, "src/b.ts");
  assert.ok(b.state === "text" && b.text === "export const b = 1;\n" && !b.cut && !b.guessed);
  await assert.rejects(files.list(s.threadId, "nowhere", false), /no longer there/);
});

test("files: ways out of the copy are refused, also through links; git's own folder too", async (t) => {
  const s = await setup(t);
  const { files } = s.work;
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "z7-out-")));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, "x.txt"), "secret");
  symlinkSync(join(outside, "x.txt"), join(s.dir, "link.txt"));
  symlinkSync(outside, join(s.dir, "way"));
  symlinkSync("a.txt", join(s.dir, "inside.txt"));
  symlinkSync(join(s.dir, "nowhere"), join(s.dir, "dead"));
  s.write(".env", "T=1");
  symlinkSync(".env", join(s.dir, "harmless.txt"));
  symlinkSync(".git/config", join(s.dir, "conf"));
  assert.deepEqual(["link.txt", "way/x.txt", "dead", "harmless.txt", "conf"].map((p) => files.read(s.threadId, p).state), ["outside", "outside", "gone", "secret", "outside"]);
  assert.equal(files.read(s.threadId, "inside.txt").state, "text");
  for (const p of ["../x", "/etc/passwd", ".git/config", "src/../../x", "a//b"]) assert.throws(() => files.read(s.threadId, p), /not a file of this chat/, p);
  await assert.rejects(files.list(s.threadId, "way", true), /no longer there/);
});

test("files: images, binary, huge, empty and not UTF-8; one that is gone or may not be read", async (t) => {
  const s = await setup(t);
  const { files } = s.work;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  s.write("p.png", png);
  s.write("x.bin", Buffer.from([1, 0, 2]));
  s.write("latin.txt", Buffer.from([0x67, 0x72, 0xfc, 0x6e]));
  s.write("wide.txt", Buffer.from("﻿hi", "utf16le"));
  s.write("huge.txt", "ü".repeat(800_000));
  s.write("empty", "");
  const image = files.read(s.threadId, "p.png");
  assert.ok(image.state === "image");
  const got = await fetch(`http://127.0.0.1:${s.server.port}${image.url}`);
  assert.deepEqual([got.status, got.headers.get("content-type"), Buffer.from(await got.arrayBuffer()).equals(png)], [200, "image/png", true]);
  assert.equal((await fetch(`http://127.0.0.1:${s.server.port}/api/chat-file?chat=${s.threadId}&path=a.txt`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${s.server.port}/api/chat-file?chat=x&path=..%2Fp.png`)).status, 404);
  assert.equal(files.read(s.threadId, "x.bin").state, "binary");
  const text = (p: string) => files.read(s.threadId, p) as Extract<ReturnType<typeof files.read>, { state: "text" }>;
  assert.deepEqual([text("latin.txt").text, text("latin.txt").guessed, text("wide.txt").text, text("empty").text], ["grün", true, "hi", ""]);
  assert.deepEqual([text("huge.txt").cut, text("huge.txt").guessed, text("huge.txt").text.length], [true, false, 512 * 1024]);
  assert.equal(files.read(s.threadId, "nope").state, "gone");
  chmodSync(join(s.dir, "a.txt"), 0);
  assert.throws(() => files.read(s.threadId, "a.txt"), /can't be opened/);
});

test("files: search by name and in the text", async (t) => {
  const s = await setup(t, { "src/ReportPage.tsx": "const Total = 1;\n", "src/report/index.ts": "total\n", "docs/readme.md": "nothing\n", ".env.production": "total=1\n" });
  s.write("src/new.ts", `${"y".repeat(500)} TOTAL here\n`);
  const names = async (q: string) => (await s.work.files.search(s.threadId, q, "name")).hits.map((h) => h.path);
  assert.deepEqual(await names("report"), ["src/ReportPage.tsx", "src/report/index.ts"]);
  assert.deepEqual([await names("rpage"), await names("src index"), await names("zzz")], [["src/ReportPage.tsx"], ["src/report/index.ts"], []]);
  const found = async (q: string) => (await s.work.files.search(s.threadId, q, "text")).hits.map((h) => [h.path, h.line]);
  assert.deepEqual(await found("total"), [["src/ReportPage.tsx", 1], ["src/new.ts", 1], ["src/report/index.ts", 1]]);
  assert.deepEqual([await found("Total"), await found("-e"), await found("(")], [[["src/ReportPage.tsx", 1]], [], []]);
  assert.match((await s.work.files.search(s.threadId, "TOTAL", "text")).hits[0]!.text!, /^….*TOTAL here$/);
  rmSync(join(s.dir, "docs/readme.md"));
  assert.deepEqual(await names("readme"), []);
});

test("whoever looks at a folder is told when something in it changes", async (t) => {
  const s = await setup(t);
  let told = 0;
  let about: readonly string[] | undefined;
  s.team.changes.listen((what, chats) => void (what === "files" && (told++, (about = chats))));
  s.work.watch.look(s.dir);
  await new Promise((r) => setTimeout(r, 300));
  told = 0;
  s.write("node_modules/x.js", "x");
  await new Promise((r) => setTimeout(r, 700));
  const noise = told;
  s.write("a.txt", "new\n");
  await until(() => told > noise, "the news", 5000);
  assert.deepEqual(about, [s.threadId]);
});

test("Claude is told once what the user changed: between two answers, and while it was working", async (t) => {
  const s = await setup(t);
  const one = await s.answer("one", () => s.write("a.txt", "by claude\n"));
  assert.doesNotMatch(one.prompt, /note>/, "nothing to say at the start");
  s.write("a.txt", "by hand\n");
  s.write("odd \"name\".txt", "x\n");
  s.write(".env", "KEY=1\n");
  const two = await s.answer("two", () => {
    s.write("b.txt", "by hand too\n");
    s.snapshots.byUser(s.threadId, ["b.txt", ".env"]);
  });
  assert.match(two.prompt, /^<note>These files were changed since[^<]*: "a\.txt", "odd \\"name\\"\.txt"\. [^<]*<\/note>\n\ntwo$/);
  const three = await s.answer("three", () => {});
  assert.match(three.prompt, /: "b\.txt"\. /);
  assert.doesNotMatch(three.prompt, /env/);
  // Nobody works: the next checkpoint sees it by itself.
  s.snapshots.byUser(s.threadId, ["c.txt"]);
  assert.equal((await s.answer("four", () => {})).prompt, "four");
});
