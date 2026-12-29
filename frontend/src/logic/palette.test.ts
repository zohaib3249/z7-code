import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageHit, Thread } from "../../../shared/protocol.ts";
import { goTos, keyText } from "./palette.ts";
import { type Card, OPEN_FOLDER } from "./sidebar.ts";

const card = (id: string, title: string, branch: string | null = null): Card => ({ chat: { id, title, branch, updatedAt: "2026-12-29T10:00:00Z", runState: "idle", badge: null } as unknown as Thread, repo: "shop", extra: null });
const given = { chats: [card("1", "Fix the cart"), card("2", "Prices", "new-cart"), card("3", "Emails")], places: [{ value: OPEN_FOLDER, label: "Open a folder…" }, { value: "p1", label: "shop" }], said: [], now: Date.parse("2026-12-29T12:00:00Z"), here: null };
const labels = (words: string, more = {}) => Object.fromEntries(goTos({ ...given, words, ...more }).map((g) => [g.name, g.rows.map((r) => r.label)]));

test("without words: the last chats but not the open one, where to start, pages", () => {
  const all = labels("", { here: "1" });
  assert.deepEqual(all["Recent chats"], ["Prices", "Emails"]);
  assert.deepEqual(all.Start, ["Open a folder…", "New chat: shop"]);
  assert.deepEqual(all.Pages, ["Inbox", "Automations", "Databases", "Servers"]);
});

test("words find a chat by its title or branch, and a setting by what is on it", () => {
  assert.deepEqual(labels("cart").Chats, ["Fix the cart", "Prices"]);
  assert.deepEqual(labels("tailscale").Pages, ["Phone and other devices"]);
  assert.deepEqual(labels("nothing like it"), {});
});

test("a chat found by its name is not there again for what was said in it", () => {
  const said = [{ threadId: "1", itemId: "a", title: "Fix the cart", text: "the cart" }, { threadId: "3", itemId: "b", title: "Emails", text: "about\n the cart" }] as unknown as MessageHit[];
  assert.deepEqual(goTos({ ...given, words: "cart", said }).at(-1), { name: "In messages", rows: [{ to: "/chat/3?msg=b", label: "Emails", note: "about the cart", icon: "search" }] });
});

test("the key as this computer has it", () => assert.deepEqual([keyText("K", "MacIntel"), keyText("K", "Win32")], ["⌘K", "Ctrl K"]));
