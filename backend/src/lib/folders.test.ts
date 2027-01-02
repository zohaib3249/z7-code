import assert from "node:assert/strict";
import { test } from "node:test";
import { systemFor } from "../system/index.ts";
import { isWholePath, pathStart } from "./folders.ts";

const [darwin, win32] = [systemFor("darwin"), systemFor("win32")];

test("a whole path: from the top of the disk or from home; on Windows with a drive too", () => {
  for (const p of ["/Users/ann/shop", "~", "~/shop"]) assert.equal(isWholePath(p, darwin), true, p);
  for (const p of ["shop", "C:\\Users\\ann", "~ann"]) assert.equal(isWholePath(p, darwin), false, p);
  for (const p of ["C:\\Users\\ann\\shop", "D:/work", "\\\\server\\share\\x", "~", "~\\shop", "~/shop"]) assert.equal(isWholePath(p, win32), true, p);
  for (const p of ["shop", "C:shop", "..\\shop"]) assert.equal(isWholePath(p, win32), false, p);
});

test("how the user is told to write one names what fits the computer", () => {
  assert.match(pathStart(darwin), /"\/" or "~"/);
  assert.match(pathStart(win32), /C:\\/);
});
