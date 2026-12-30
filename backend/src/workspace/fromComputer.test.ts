// What the user brings into a chat's folder: copies from there or another chat, and files from the computer.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer } from "../test/wsHarness.ts";

async function setup(t: TestContext) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-bring-")));
  const [a, b] = [join(top, "a"), join(top, "b")];
  for (const dir of [a, b]) mkdirSync(join(dir, ".git"), { recursive: true });
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const chat = (dir: string) => seedThread(s.store, { workspaceKind: "existing", worktreePath: dir }).id;
  const own = { origin: `http://127.0.0.1:${s.server.port}` };
  const send = (path: string, body: string | Buffer, chatId: string, headers: Record<string, string> = own) =>
    fetch(`http://127.0.0.1:${s.server.port}/api/code-file?${new URLSearchParams({ chat: chatId, path })}`, { method: "PUT", body: body as string, headers });
  return { ...s, a, b, one: chat(a), two: chat(b), send, editing: s.work.editing };
}

test("a copy goes into another folder or chat, and never over what is there", async (t) => {
  const { editing, a, b, one, two } = await setup(t);
  mkdirSync(join(a, "src/in"), { recursive: true });
  writeFileSync(join(a, "src/x.ts"), "x");
  writeFileSync(join(a, "src/in/y.ts"), "y");
  assert.deepEqual(await editing.copy({ threadId: one, path: "src/x.ts" }, one, ""), { path: "x.ts" });
  assert.deepEqual(await editing.copy({ threadId: one, path: "src/x.ts" }, one, "src"), { path: "src/x copy.ts" });
  assert.deepEqual(await editing.copy({ threadId: one, path: "src/x.ts" }, one, "src"), { path: "src/x copy 2.ts" });
  assert.deepEqual(await editing.copy({ threadId: one, path: "src" }, two, ""), { path: "src" });
  assert.equal(readFileSync(join(b, "src/in/y.ts"), "utf8"), "y");
  await assert.rejects(editing.copy({ threadId: one, path: "src" }, one, "src/in"), /into itself/);
  await assert.rejects(editing.copy({ threadId: one, path: "../b/src" }, one, ""), /not a file of this chat/);
  assert.deepEqual(editing.room(one, "src", ["x.ts", "new.ts"]), ["x copy 3.ts", "new.ts"]);
});

test("a file from the computer arrives whole, with its folders, only from our page", async (t) => {
  const { a, one, send } = await setup(t);
  const big = Buffer.alloc(12_000_000, 7);
  assert.equal((await send("new/deep/big.bin", big, one)).status, 200);
  assert.ok(readFileSync(join(a, "new/deep/big.bin")).equals(big));
  assert.equal((await send("empty.txt", "", one)).status, 200);
  assert.equal(readFileSync(join(a, "empty.txt")).length, 0);

  const again = await send("empty.txt", "other", one);
  assert.equal(again.status, 409);
  assert.match(((await again.json()) as { message: string }).message, /already something called/);
  assert.equal((await send("../b/out.txt", "x", one)).status, 409);
  assert.equal((await send(".git/hooks/pre-commit", "x", one)).status, 409);
  assert.equal((await send("no.txt", "x", one, {})).status, 403);
  assert.notEqual((await send("no.txt", "x", one, { origin: "https://evil.test" })).status, 200);
  assert.ok(!existsSync(join(a, "no.txt")));
  assert.deepEqual(readdirSync(a).sort(), [".git", "empty.txt", "new"]);
});
