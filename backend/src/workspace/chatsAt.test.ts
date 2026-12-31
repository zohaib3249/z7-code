import { test } from "node:test";
import assert from "node:assert/strict";
import { newStore, seedThread } from "../test/fixtures.ts";
import { chatsAt } from "./chatsAt.ts";

test("a change in a folder is about the chats that work in it, around it and inside it, and the chat they are parts of", () => {
  const { store } = newStore();
  const at = (worktreePath: string | null, more: { partOf?: string } = {}) => seedThread(store, { workspaceKind: worktreePath === null ? "new" : "existing", worktreePath, ...more }).id;
  const [shop, same, inside, other, near] = [at("/x/shop"), at("/x/shop"), at("/x/shop/fe"), at("/y"), at("/x/shop-2")];
  const part = at("/z/copy", { partOf: other });
  const all = (...folders: string[]) => new Set(chatsAt(store.db, folders).filter((id) => [shop, same, inside, other, near, part].includes(id)));
  assert.deepEqual(all("/x/shop"), new Set([shop, same, inside]));
  assert.deepEqual(all("/x/shop/fe"), new Set([shop, same, inside]));
  assert.deepEqual(all("/z/copy"), new Set([part, other]));
  assert.deepEqual(all("/y", "/x/shop-2"), new Set([other, near]));
  assert.deepEqual(all(), new Set());
});
