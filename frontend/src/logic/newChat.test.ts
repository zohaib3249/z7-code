import { test } from "node:test";
import assert from "node:assert/strict";
import type { BranchList, ChatStart } from "../../../shared/protocol.ts";
import { RequestError } from "../rpc/socket.ts";
import { branchChoices, ChatDraft } from "./newChat.ts";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
let n = 0;
const upload = async (f: File) => {
  if (f.name === "bad.zip") throw new RequestError({ code: "bad_request", message: "bad.zip can't be added." });
  return { id: `f${++n}`, name: f.name, kind: "text" as const, mimeType: "text/plain", sizeBytes: 1 };
};
const file = (name: string) => new File(["x"], name);
const DEFAULTS = { mode: "auto" as const, agent: "lead" };

test("the draft survives a reload, with its files; a failed start sent again is the same chat; a changed one is another", async () => {
  const s = store();
  const a = new ChatDraft("p", upload, s);
  assert.equal(a.isReady(), false);
  a.change({ text: "Add CSV", mode: "plan", from: { new: "csv" } });
  await a.add([file("a.txt"), file("bad.zip")]);
  assert.deepEqual([a.getState().error, a.getState().files.length, a.getState().adding], ["bad.zip can't be added.", 1, []]);
  const sent: ChatStart[] = [];
  const fail = async (c: ChatStart) => {
    sent.push(c);
    throw new RequestError({ code: "disconnected", message: "Lost." });
  };
  await a.send(DEFAULTS, fail);
  assert.equal(a.getState().error, "Lost.");
  const b = new ChatDraft("p", upload, s);
  assert.deepEqual(b.getState(), { ...a.getState(), error: null });
  await b.send(DEFAULTS, fail);
  b.change({ text: "Add CSV now" });
  await b.send(DEFAULTS, async (c) => void sent.push(c));
  assert.equal(sent[0]!.commandId, sent[1]!.commandId);
  assert.notEqual(sent[1]!.commandId, sent[2]!.commandId);
  assert.deepEqual([sent[2]!.mode, sent[2]!.agent, sent[2]!.attachments], ["plan", "lead", [b.getState().files[0]?.id ?? sent[0]!.attachments[0]]]);
  assert.deepEqual([b.getState().text, b.getState().files, b.getState().from], ["", [], { here: true }]);
});

test("at most ten files; nothing starts twice or while a file is on its way", async () => {
  const d = new ChatDraft("p", upload, store());
  await d.add(Array.from({ length: 12 }, (_, i) => file(`${i}.txt`)));
  assert.equal(d.getState().files.length, 10);
  assert.match(d.getState().error!, /at most 10/);
  d.remove(d.getState().files[0]!.id);
  const adding = d.add([file("late.txt")]);
  assert.equal(d.isReady(), false);
  await adding;
  let starts = 0;
  let done = () => {};
  const start = () => new Promise<void>((r) => ((starts += 1), (done = r)));
  const first = d.send(DEFAULTS, start);
  await d.send(DEFAULTS, start);
  d.change({ text: "typed while starting" });
  assert.deepEqual([starts, d.getState().text], [1, ""]);
  done();
  await first;
});

test("a draft goes along to another page, above what is written there", () => {
  const from = new ChatDraft("away", upload, store());
  from.change({ text: "hi", mode: "plan" });
  const to = new ChatDraft("p", upload, store());
  to.putBack(from.getState());
  assert.deepEqual([to.getState().text, to.getState().mode], ["hi", "plan"]);
  from.change({ text: "other" });
  to.putBack(from.getState());
  assert.equal(to.getState().text, "other\n\nhi");
  to.putBack(new ChatDraft("nothing", upload, store()).getState());
  assert.deepEqual([to.getState().text, to.getState().mode], ["other\n\nhi", "plan"]);
  from.clear();
  assert.equal(from.getState().text, "");
});

test("a ticket alone is enough to start, and goes along to another page", async () => {
  const d = new ChatDraft("away", upload, store());
  assert.equal(d.isReady(), false);
  d.change({ ticket: "APP-1" });
  assert.equal(d.isReady(), true);
  const to = new ChatDraft("p", upload, store());
  to.putBack(d.getState());
  assert.equal(to.getState().ticket, "APP-1");
  let sent: unknown;
  await to.send({ mode: "auto", agent: null }, async (chat) => void (sent = chat.ticket));
  assert.deepEqual([sent, to.getState().ticket], ["APP-1", null]);
});

const LIST: BranchList = {
  own: { folder: "~/code/shop", branch: "fix-it", chats: 1 },
  main: "main",
  more: 0,
  unsaved: false,
  problem: null,
  onGitHub: null,
  account: null,
  rows: [
    { name: "open-one", where: "open", chats: 1 },
    { name: "mine", where: "folder", chats: 0 },
    { name: "there", where: "github", chats: 0 },
  ],
};

test("branches: what each row says and starts from", () => {
  const { choices } = branchChoices(LIST, "", { branch: "open-one" }, 5);
  assert.deepEqual(choices.map((c) => [c.title, c.picked]), [["In your folder", false], ["New branch from main", false], ["open-one", true], ["mine", false], ["there", false]]);
  assert.equal(choices[2]!.about, "Already open here with 1 chat. Yours joins it in the same files");
  assert.deepEqual(choices[3]!.from, { new: null, base: "mine" });
  const own = branchChoices(LIST, "", { here: true }, 5).choices[0]!;
  assert.deepEqual([own.picked, own.about], [true, "~/code/shop, on the branch that is checked out there: fix-it. 1 chat works here too; they take turns"]);
  assert.match(branchChoices({ ...LIST, own: null }, "", { here: true }, 5).choices[0]!.about, /cloned when you start/);
});

test("branches: a typed name is offered as new, unless it is there or can't be", () => {
  const typed = (t: string, rows = LIST.rows) => branchChoices({ ...LIST, rows }, t, { new: null }, 5);
  assert.deepEqual(typed("my idea", []).choices.map((c) => [c.title, c.from]), [["New branch my-idea", { new: "my-idea" }]]);
  assert.deepEqual(typed("THERE", [LIST.rows[2]!]).choices.map((c) => c.title), ["there"]);
  assert.match(typed("main", []).problem!, /main stays clean/);
  assert.match(typed("a..b", []).problem!, /two dots/);
});

test("branches: the picked one stays in sight when the list is cut", () => {
  const { choices, more } = branchChoices(LIST, "", { branch: "there" }, 1);
  assert.deepEqual([choices.map((c) => c.title), more], [["In your folder", "New branch from main", "there", "open-one"], 2]);
  assert.equal(branchChoices(LIST, "", { new: "typed-one" }, 1).choices[2]!.picked, true);
});

test("a message kept from when there was Code and UI goes on in Auto", () => {
  const kept = JSON.stringify({ text: "Do it", mode: "ui", agent: null, from: { here: true }, files: [], attempt: null });
  const draft = new ChatDraft("shop", async () => Promise.reject(new Error("no")), { getItem: () => kept, setItem: () => {}, removeItem: () => {} });
  assert.deepEqual([draft.getState().mode, draft.getState().text], ["auto", "Do it"]);
});

const lasting = () => {
  const s = store();
  return { ...s, setItem: (k: string, v: string) => (s.setItem(k, v), true) };
};
const never = () => Promise.reject(new RequestError({ code: "disconnected", message: "Lost." }));

test("closing the app keeps what is written; once sent it does not come back, in no window", async () => {
  const last = lasting();
  const [tab, other] = [store(), store()];
  const a = new ChatDraft("p", upload, tab, undefined, last);
  a.change({ text: "half a thought" });
  const b = new ChatDraft("p", upload, other, undefined, last);
  assert.equal(b.getState().text, "half a thought");
  b.change({ text: "a whole one" });
  a.heard("new:p");
  assert.equal(a.getState().text, "a whole one");
  await b.send(DEFAULTS, async () => {});
  a.heard("new:p");
  assert.equal(a.getState().text, "");
  assert.equal(new ChatDraft("p", upload, tab, undefined, last).getState().text, "");
  assert.equal(new ChatDraft("p", upload, store(), undefined, last).getState().text, "");
});

test("a password in what is written is not kept for longer than the tab", () => {
  const last = lasting();
  const tab = store();
  new ChatDraft("p", upload, tab, undefined, last).change({ text: "token ghp_" + "a1B2".repeat(9) });
  assert.equal(last.getItem("new:p"), null);
  assert.match(new ChatDraft("p", upload, tab, undefined, last).getState().text, /ghp_/);
});

test("closed before the answer came: the same id is sent again, and if it arrived the draft is gone", async () => {
  const last = lasting();
  const ids: string[] = [];
  const send = (d: ChatDraft) => d.send(DEFAULTS, (c) => (ids.push(c.commandId), never()), [], { ids: ["m1"], after: 5 });
  const a = new ChatDraft("chat:t", upload, store(), undefined, last);
  a.change({ text: "go on" });
  await send(a);
  const b = new ChatDraft("chat:t", upload, store(), undefined, last);
  // Another one with the same words from further back came in, and the one that waited moved.
  b.arrived([{ id: "m0", position: 2 }, { id: "m1", position: 9 }]);
  assert.equal(b.getState().text, "go on");
  await send(b);
  assert.equal(ids[0], ids[1]);
  const c = new ChatDraft("chat:t", upload, store(), undefined, last);
  c.arrived([{ id: "m1", position: 5 }, { id: "m2", position: 6 }]);
  assert.deepEqual([c.getState().text, last.getItem("new:chat:t")], ["", null]);
});
