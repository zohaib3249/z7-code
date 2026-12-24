import { test } from "node:test";
import assert from "node:assert/strict";
import { Decisions } from "../inbox/decisions.ts";
import { Changes } from "../lib/changes.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { recentNotices } from "./notices.ts";

test("notices: open questions once, long jobs that are over, nothing old, short, answered or going on", () => {
  const { db, store } = newStore();
  const decisions = new Decisions(db, new Changes());
  const chat = seedThread(store, { title: "Tidy up" });
  const now = Date.now();
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  let n = 0;
  const run = (threadId: string, from: number, to: number | null, status: string) => {
    n += 1;
    db.prepare("INSERT INTO runs (id, thread_id, ordinal, user_item_id, status, model, requested_at, started_at, completed_at) VALUES (?, ?, ?, 'i', ?, 'm', ?, ?, ?)").run(`r${n}`, threadId, 100 + n, status, ago(from), ago(from), to === null ? null : ago(to));
  };
  run(chat.id, 600, 300, "completed"); // more came after it
  run(chat.id, 290, 100, "completed");
  run(seedThread(store).id, 50, 20, "completed"); // short
  run(seedThread(store).id, 9000, 8000, "completed"); // long ago
  run(seedThread(store).id, 300, 10, "interrupted"); // the user stopped it
  run(seedThread(store, { title: "Broken" }).id, 90, 5, "failed");
  const open = { kind: "allow" as const, threadId: chat.id, details: { tool: "Bash", input: {}, words: "x", why: null, guardrail: null, always: null } };
  const asked = decisions.open({ ...open, key: "a", title: "Run pnpm build" });
  decisions.open({ ...open, key: "b", title: "Other" });
  decisions.close("b", "gone");
  const item = (id: string) => db.prepare("INSERT INTO items (id, thread_id, position, type, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, 'approval_request', 'pending', '{}', ?, ?)").run(id, chat.id, (n += 1), ago(1), ago(1));
  item("a"); // the same question, in the chat too
  item("c");
  assert.deepEqual(
    recentNotices(db).map((x) => [x.id, x.title, x.text]).sort(),
    [
      ["ask:a", "Tidy up", "Needs you: Run pnpm build"],
      ["ask:c", "Tidy up", "Needs you: an answer in the chat."],
      ["end:r2", "Tidy up", "Finished after 3 minutes."],
      ["end:r6", "Broken", "Stopped because something went wrong. Open the chat to see what."],
    ],
  );
  assert.deepEqual(recentNotices(db).find((x) => x.id === "ask:a")!.open, { decisionId: asked.id });
});
