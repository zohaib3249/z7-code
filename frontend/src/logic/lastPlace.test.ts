import { test } from "node:test";
import assert from "node:assert/strict";
import type { Thread } from "../../../shared/protocol.ts";
import { placeToKeep, startAt } from "./lastPlace.ts";

const spot = { chat: "t1", item: "i", top: 3 };
const kept = (place: string | null, ids: string[] | null = ["t1"]) => ({
  place: () => place,
  spot: () => spot,
  list: () => (ids === null ? null : { boot: "b", seq: 1, data: { projects: [], threads: ids.map((id) => ({ id }) as Thread) } }),
});
const at = (pathname: string, search = "") => ({ pathname, search });

test("the start address goes back to the last chat and to where it was read", () => {
  assert.deepEqual(startAt(at("/"), false, kept("/chat/t1?file=a")), { back: "/chat/t1?file=a", spot });
  assert.equal(startAt(at("/"), false, kept(null)).back, null);
  // Not known yet: the app looks once it is connected.
  assert.equal(startAt(at("/"), false, kept("/chat/t1", null)).back, "/chat/t1");
});

test("a chat that is gone is not gone back to", () => {
  assert.equal(startAt(at("/"), false, kept("/chat/t2")).back, null);
});

test("an address of its own wins; only a reload keeps the reading there", () => {
  assert.deepEqual(startAt(at("/chat/t9"), false, kept("/chat/t1")), { back: null, spot: null });
  assert.deepEqual(startAt(at("/chat/t1"), true, kept("/chat/t1")), { back: null, spot });
  assert.equal(startAt(at("/", "?x=1"), false, kept("/chat/t1")).back, null);
});

test("no place to come back to: start, setup, a window of its own, a message in the address", () => {
  assert.deepEqual([placeToKeep("/", ""), placeToKeep("/setup", ""), placeToKeep("/chat/t1", "?full=1")], [null, null, null]);
  assert.equal(placeToKeep("/chat/t1", "?msg=5&file=a"), "/chat/t1?file=a");
});
