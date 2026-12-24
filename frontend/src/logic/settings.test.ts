import { test } from "node:test";
import assert from "node:assert/strict";
import type { Notice } from "../../../shared/protocol.ts";
import { takeNew } from "./notices.ts";
import { emptyTool, fieldsOf, formOf, joinWords, splitWords } from "./toolForm.ts";

test("a program with its words: as in a terminal, there and back", () => {
  assert.deepEqual(splitWords(`npx -y "my server" --dir '/a b' x\\ y ""`), ["npx", "-y", "my server", "--dir", "/a b", "x y", ""]);
  assert.equal(splitWords(`npx "open`), null);
  assert.deepEqual(splitWords("  "), []);
  for (const words of [["npx", "-y", "@x/y@1"], ["a b", "it's", "", 'say "hi"', "back\\slash", "$HOME;rm"]]) assert.deepEqual(splitWords(joinWords(words)), words);
});

test("a kept secret is not sent again; a new one is; empty lines are left out", () => {
  const server = { id: "1", on: true, tested: null, plugin: null, name: "notes", about: "", repos: null, agents: ["a"], kind: "program" as const, command: "npx", args: ["x"], url: "", values: [{ name: "KEY", secret: true, value: null }, { name: "MODE", secret: false, value: "fast" }] };
  const form = formOf(server);
  assert.deepEqual(fieldsOf(form)!.values, server.values);
  assert.deepEqual([fieldsOf(form)!.command, fieldsOf(form)!.args], ["npx", ["x"]]);
  form.values[0]!.value = "new";
  form.values.push({ key: 9, name: "", value: "", secret: true, kept: false }, { key: 10, name: "NEW", value: "", secret: true, kept: false });
  assert.deepEqual(fieldsOf(form)!.values.map((v) => v.value), ["new", "fast", ""]);
  assert.equal(fieldsOf({ ...emptyTool(), line: "'" }), null);
});

test("a notice is told once, also by another tab; what was there at the first look is not news", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const n = (id: string): Notice => ({ id, title: "", text: "", open: { threadId: "t" }, at: "" });
  assert.deepEqual(takeNew(storage, [n("a")]), []);
  assert.deepEqual(takeNew(storage, [n("a"), n("b")]).map((x) => x.id), ["b"]);
  assert.deepEqual(takeNew(storage, [n("a"), n("b")]), []);
  for (let i = 0; i < 400; i += 1) takeNew(storage, [n(`x${i}`)]);
  assert.equal((JSON.parse([...kept.values()][0]!) as string[]).length, 300);
  kept.set([...kept.keys()][0]!, "{broken");
  assert.deepEqual(takeNew(storage, [n("a")]), []);
});
