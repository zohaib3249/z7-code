import assert from "node:assert/strict";
import { test } from "node:test";
import { newStore, seedThread } from "../test/fixtures.ts";
import { ChatNames } from "./nameChat.ts";
import { titleFrom } from "./title.ts";

function setup(answers: (string | Error)[]) {
  const { store } = newStore();
  const id = seedThread(store, {}).id;
  const asked: string[] = [];
  let meanwhile = () => {};
  const names = new ChatNames(store, async ({ prompt }) => {
    asked.push(prompt);
    meanwhile();
    const a = answers.shift() ?? "";
    if (a instanceof Error) throw a;
    return { title: a };
  });
  let n = 0;
  const say = async (text: string) => {
    store.sendMessage({ commandId: `c${++n}`, threadId: id, text, status: "queued" });
    if (n === 1) store.renameThread(id, titleFrom(text));
    await names.look(id);
    return store.getThread(id)!.title;
  };
  return { store, id, asked, say, during: (f: () => void) => (meanwhile = f) };
}

test("a chat gets a title of what it is about, once", async () => {
  const s = setup([' "Fix slow checkout." ']);
  assert.equal(await s.say("can yu look why chekout slow"), "Fix slow checkout");
  assert.equal(await s.say("and now the cart"), "Fix slow checkout");
  assert.equal(s.asked.length, 1);
});

test("a greeting gives none yet, the next message does", async () => {
  const s = setup(["", "Review pull request 89"]);
  assert.equal(await s.say("hi"), "hi");
  assert.equal(await s.say("review pr 89"), "Review pull request 89");
  assert.match(s.asked[1]!, /hi\n\nreview pr 89/);
});

test("the user's own title stays, also one given meanwhile, and a failure changes nothing", async () => {
  const s = setup(["Other"]);
  s.during(() => s.store.renameThread(s.id, "Mine"));
  assert.equal(await s.say("do it"), "Mine");
  await s.say("more");
  assert.equal(s.asked.length, 1);
  assert.equal(await setup([new Error("no limit left")]).say("do it"), "do it");
});
