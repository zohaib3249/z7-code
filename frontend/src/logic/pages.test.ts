import { test } from "node:test";
import assert from "node:assert/strict";
import { Pages, rowsOf } from "./pages.ts";

interface Page {
  rows: number[];
  next: string | null;
}
const settled = () => new Promise((r) => setImmediate(r));
/** Pages of three; the cursor is the last row, as the server gives it. */
function list(rows: number[]) {
  const now = { rows, asked: [] as string[], away: false };
  const page = (after: string | null): Page => {
    const from = after === null ? 0 : now.rows.findIndex((r) => r < Number(after));
    const part = from < 0 ? [] : now.rows.slice(from, from + 3);
    return { rows: part, next: from >= 0 && now.rows.length > from + 3 ? String(part.at(-1)) : null };
  };
  const pages = new Pages<Page>(async (after) => {
    now.asked.push(after);
    if (now.away) throw new Error("The connection was lost.");
    return page(after);
  }, (p) => p.next);
  return { now, page, pages, rows: () => rowsOf(pages.getState().pages, (p) => p.rows, (r) => r) };
}

test("one more page with each press, until there are no more", async () => {
  const l = list([9, 8, 7, 6, 5, 4, 3]);
  l.pages.first(l.page(null));
  assert.deepEqual([l.rows(), l.pages.getState().more, l.now.asked], [[9, 8, 7], true, []]);
  l.pages.more();
  l.pages.more();
  assert.equal(l.pages.getState().busy, true);
  await settled();
  assert.deepEqual(l.rows(), [9, 8, 7, 6, 5, 4]);
  l.pages.more();
  await settled();
  assert.deepEqual([l.rows().length, l.pages.getState().more, l.now.asked], [7, false, ["7", "4"]]);
});

test("the list changes by itself: opened pages stay, and no row falls between two of them", async () => {
  const l = list([9, 8, 7, 6, 5, 4, 3]);
  l.pages.first(l.page(null));
  l.pages.more();
  await settled();
  l.now.rows = [10, 9, 8, 7, 6, 4, 3];
  l.pages.first(l.page(null));
  assert.deepEqual(l.rows(), [9, 8, 7, 6, 5, 4], "nothing moves until all is there");
  await settled();
  assert.deepEqual(l.rows(), [10, 9, 8, 7, 6, 4]);
  l.pages.restart();
  assert.deepEqual([l.rows(), l.pages.getState().more], [[10, 9, 8], true]);
});

test("a press while the list changes, and a lost connection", async () => {
  const l = list([9, 8, 7, 6, 5, 4, 3]);
  l.pages.first(l.page(null));
  l.pages.more();
  l.pages.first(l.page(null));
  await settled();
  assert.deepEqual([l.rows().length, l.pages.getState().busy], [6, false]);
  l.now.away = true;
  l.pages.first(l.page(null));
  await settled();
  assert.deepEqual([l.rows().length, l.pages.getState().error], [6, null]);
  l.pages.more();
  await settled();
  const { error, more, busy } = l.pages.getState();
  assert.deepEqual([l.rows().length, error !== null, more, busy], [6, true, true, false]);
  l.now.away = false;
  l.pages.more();
  await settled();
  assert.deepEqual([l.rows().length, l.pages.getState().error], [7, null]);
});
