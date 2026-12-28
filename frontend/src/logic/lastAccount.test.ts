import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatStart } from "../../../shared/protocol.ts";
import { lastAccount, rememberAccount } from "./lastAccount.ts";
import { ChatDraft, moveDraft } from "./newChat.ts";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

test("the account picked last goes with the next new chat, also when the draft moves to another repo; each program has its own", async () => {
  const s = store();
  rememberAccount("claude", "work", s);
  assert.deepEqual([lastAccount("claude", s), lastAccount("codex", s)], ["work", null]);
  const upload = async () => assert.fail();
  const [here, there] = [new ChatDraft("a", upload, store()), new ChatDraft("b", upload, store())];
  here.change({ text: "hi" });
  moveDraft(here, there);
  const sent: ChatStart[] = [];
  const start = async (c: ChatStart) => void sent.push(c);
  await there.send({ mode: "auto", agent: null, account: lastAccount("claude", s) }, start);
  rememberAccount("claude", null, s);
  there.change({ text: "again" });
  await there.send({ mode: "auto", agent: null, account: lastAccount("claude", s) }, start);
  assert.deepEqual(sent.map((c) => c.account), ["work", undefined]);
});
