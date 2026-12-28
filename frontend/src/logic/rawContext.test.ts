import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawEntry } from "../../../shared/context.ts";
import { fits, sizeText } from "./rawContext.ts";

const e = (role: RawEntry["role"], what: string, text = ""): RawEntry => ({ id: what, role, what, text, letters: text.length, at: null });

test("what is shown: by who said it, and by words", () => {
  assert.equal(fits(e("assistant", "Calls Bash", "ls"), "tool", ""), true, "a call stands with its result");
  assert.equal(fits(e("assistant", "Says", "ls"), "tool", ""), false);
  assert.equal(fits(e("system", "System prompt", "You are an agent"), "all", "agent SYSTEM"), true);
  assert.equal(fits(e("system", "System prompt", "You are an agent"), "user", "agent"), false);
});
test("sizes", () => assert.deepEqual([1, 999, 1_234, 45_600, 1_200_000].map(sizeText), ["1 letter", "999 letters", "1.2k letters", "46k letters", "1.2M letters"]));
