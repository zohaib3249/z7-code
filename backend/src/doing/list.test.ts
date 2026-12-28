import { test } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NEVER, NOT_HERE } from "./coverage.ts";
import { LIST, READS } from "./list.ts";
import { appTools } from "./tools.ts";
import { BY_HAND_ONLY, SETTINGS } from "./settings.ts";
import type { Doing } from "./doing.ts";
import { HREF, readRoute } from "../../../frontend/src/logic/route.ts";

const src = join(import.meta.dirname, "..");
const files = globSync("**/*.ts", { cwd: src }).filter((f) => !f.endsWith(".test.ts") && !f.startsWith("test/")).map((f) => readFileSync(join(src, f), "utf8"));
/** Every method the app has, read from where they are registered. */
const registered = new Set(files.flatMap((t) => [...t.matchAll(/\b(?:register|add)\(\s*"(\w+\.\w+)"/g)].map((m) => m[1]!)));
/** And from the types both sides share, in case one is registered in a way this doesn't see. */
const shared = join(src, "../../shared");
const typed = new Set(globSync("*.ts", { cwd: shared }).flatMap((f) => [...readFileSync(join(shared, f), "utf8").matchAll(/^\s+"(\w+\.\w+)": \{\s*params/gm)].map((m) => m[1]!)));
const known = new Set([...registered, ...typed]);
const isNever = (m: string) => Object.values(NEVER).flat().some((n) => (n.endsWith(".*") ? m.startsWith(n.slice(0, -1)) : n === m));
const onList = new Set(LIST.flatMap((e) => (e.kind === "look" ? [e.method] : [...e.methods])).concat([...READS]));
/** Where each one is decided. */
const undecided = (all: Iterable<string>) => [...all].filter((m) => !onList.has(m as never) && !isNever(m) && !Object.values(NOT_HERE).flat().includes(m as never));
/** Those only the page may call: they decide, send or let agents do more. */
const ofThePage = new Set(files.flatMap((t) => [...t.matchAll(/onlyPage\(([^)]*)\)/g)].flatMap((m) => [...m[1]!.matchAll(/"([\w.]+)"/g)].map((x) => x[1]!))));

test("every entry names methods the app has, and has a name of its own", () => {
  assert.ok(known.size > 250, `only ${known.size} methods found`);
  for (const e of LIST) for (const m of e.kind === "look" ? [e.method] : e.methods) assert.ok(known.has(m), `${e.name} names ${m}`);
  for (const m of READS) assert.ok(known.has(m), m);
  assert.equal(new Set(LIST.map((e) => e.name)).size, LIST.length);
});

test("what is run without asking is on this short list, and nothing that is looked at changes something", () => {
  const now = LIST.filter((e) => e.kind === "now").map((e) => [e.name, e.kind === "now" ? e.methods.join() : ""]);
  assert.deepEqual(now, [["rename_chat", "thread.rename"], ["settle_chat", "thread.settle"], ["link_ticket", "ticket.link"], ["show_page", ""]]);
  // These two bring what the user pointed to into view and keep nothing.
  assert.deepEqual([...READS].filter((m) => ofThePage.has(m)), ["tools.read", "plugins.look"]);
  const does = new Set(LIST.flatMap((e) => (e.kind === "look" ? [] : e.methods)));
  assert.deepEqual([...READS].filter((m) => does.has(m)), []);
});

test("what an agent must never get done is not on the list", () => {
  const never = Object.values(NEVER).flat();
  for (const n of never) assert.ok(n.endsWith(".*") ? [...known].some((m) => m.startsWith(n.slice(0, -1))) : known.has(n), `${n} is no method any more`);
  for (const e of LIST) for (const m of e.kind === "look" ? [e.method] : e.methods) assert.ok(!isNever(m), `${e.name} runs ${m}`);
  for (const m of READS) assert.ok(!isNever(m), m);
});

test("every method of the app is decided about, once: a new one fails here until somebody says what it is", () => {
  assert.deepEqual([...typed].filter((m) => !registered.has(m)), [], "typed and not found where methods are registered");
  assert.deepEqual(undecided(known), [], "put them on the list (list.ts), under NEVER, or in NOT_HERE with why (coverage.ts)");
  assert.deepEqual(undecided(["thread.sendEverywhere"]), ["thread.sendEverywhere"], "one nobody has thought of is found");
  const rest = Object.values(NOT_HERE).flat();
  assert.deepEqual(rest.filter((m) => !known.has(m)), [], "these are no methods any more");
  assert.deepEqual(rest.filter((m, i) => rest.indexOf(m) !== i || onList.has(m) || isNever(m)), [], "decided twice");
});

test("every page of the app can be linked to from a chat, and each link leads to one", async () => {
  const show = LIST.find((e) => e.name === "show_page")!;
  assert.ok(show.kind === "now");
  const names = show.takes.page!.replace("One of: ", "").split(", ");
  const ids = [...readFileSync(join(src, "../../frontend/src/logic/settingsPages.ts"), "utf8").matchAll(/^  \{ id: "(\w+)"/gm)].map((m) => m[1]!);
  assert.ok(ids.length > 10);
  const links = await Promise.all(names.map(async (page) => String((await show.prepare({ page }, { threadId: "t" } as never, null as never)).with.href)));
  for (const at of links) assert.notEqual(readRoute(at.split("?")[0]!).page, "unknown", at);
  for (const at of [...Object.entries(HREF).flatMap(([name, at]) => (name === "home" || name === "setup" ? [] : [at])), ...ids.map((id) => (id === "general" ? HREF.settings : (HREF as Record<string, string>)[id] ?? `/settings/${id}`))]) assert.ok(links.includes(at), `${at} is missing`);
});

test("settings: each is decided about, and none that gives agents more can be changed from a chat", () => {
  const all = [...readFileSync(join(src, "settings/types.ts"), "utf8").match(/export interface Settings \{([^]*?)\n\}/)![1]!.matchAll(/^  (\w+):/gm)].map((m) => m[1]!);
  const mine = Object.values(SETTINGS).map((s) => s.key as string);
  assert.ok(all.length > 20);
  assert.deepEqual([...mine, ...Object.keys(BY_HAND_ONLY)].sort(), [...all].sort());
  // What holds agents back may only get tighter.
  for (const s of Object.values(SETTINGS)) if (/minutes|AtOnce|stopAt|AfterReset/i.test(s.key)) assert.ok(s.stricter, s.key);
});

test("a chat that works alone can only look, and is not told of the rest", async () => {
  const doing = {} as Doing;
  const alone = appTools(doing, "t", true);
  assert.deepEqual(alone.map((t) => t.name), ["app_look"]);
  assert.doesNotMatch(String(await alone[0]!.run({})), /merge_pull_request|with a card/);
  const both = appTools(doing, "t", false);
  assert.deepEqual(both.map((t) => t.name), ["app_look", "app_do"]);
  const all = String(await both[0]!.run({}));
  for (const e of LIST) assert.match(all, new RegExp(`- ${e.name} \\(`));
  assert.match(String(await both[0]!.run({ how: "commit" })), /with a card[^]*message: /);
  // What goes into every conversation until it is looked up stays small.
  assert.ok(both.every((t) => !t.always && t.about.length < 1_000));
});
