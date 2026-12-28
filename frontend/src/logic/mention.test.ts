import { test } from "node:test";
import assert from "node:assert/strict";
import { searchItems } from "./library.ts";
import { fitting, slashAt } from "./mention.ts";

test("a slash opens the list at the start of a word, not inside a path or an address", () => {
  assert.deepEqual(slashAt("/", 1), { from: 0, query: "", first: true });
  assert.deepEqual(slashAt("  /pl", 5), { from: 2, query: "pl", first: true });
  assert.deepEqual(slashAt("use /add-a", 10), { from: 4, query: "add-a", first: false });
  for (const text of ["src/a", "/usr/bin", "https://x", "/draw now", "and/or"]) assert.equal(slashAt(text, text.length), null, text);
});

test("names that begin with it come first, then parts of names, then what they are for", () => {
  const all = [{ name: "helper", about: "plan things" }, { name: "add-plan", about: "" }, { name: "plan", about: "" }, { name: "other", about: "" }];
  assert.deepEqual(fitting(all, "plan", (a) => a.about).map((a) => a.name), ["plan", "add-plan", "helper"]);
  assert.equal(fitting(all, "", () => "").length, 4);
});

test("a long list to add from is searched by every word", () => {
  const item = (title: string, about: string) => ({ key: title, kind: "plugin" as const, title, about, skills: null, tools: [], left: [], runs: { scripts: [], commands: [], hooks: [], settings: [], agents: [] }, broken: null, here: false });
  const all = [item("a", "Works with stripe payments"), item("stripe", "Payments"), item("b", "Else")];
  assert.deepEqual(searchItems(all, "Stripe pay").map((i) => i.title), ["a", "stripe"].sort((x) => (x === "stripe" ? 1 : -1)));
  assert.deepEqual(searchItems(all, "stripe").map((i) => i.title), ["stripe", "a"]);
});
