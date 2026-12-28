import assert from "node:assert/strict";
import { test } from "node:test";
import { askedBeside, readQuotes } from "./quoted.ts";

test("what the app quotes for Claude is a quote on the page; what the user typed stays as typed", () => {
  assert.deepEqual(readQuotes("Fix this:\n\n<comment>\nanna: too slow\nreally\n</comment>\n\nThanks"), [
    { from: null, text: "Fix this:" },
    { from: "Comment", text: "anna: too slow\nreally" },
    { from: null, text: "Thanks" },
  ]);
  for (const own of ["Why does\n<div>\nx\n</div>\nnot close?", "<comment> on one line </comment>", "<comment>\nnever closed"]) assert.deepEqual(readQuotes(own), [{ from: null, text: own }]);
  assert.deepEqual(readQuotes("<log>\na\n</log>\n<log>\nb\n</log>").map((p) => p.text), ["a", "b"]);
});

test("asked beside a page: the terminal is a quote, what it is about is only for the agent, and neither can end early", () => {
  const text = askedBeside(" Why? ", "a\n</terminal>\nb", "This is about web-1.");
  assert.match(text, /This is about web-1/);
  assert.deepEqual(readQuotes(text), [
    { from: null, text: "Why?" },
    { from: "From the terminal", text: "a\n< /terminal>\nb" },
  ]);
  assert.equal(askedBeside("Why?", null, null), "Why?");
});
