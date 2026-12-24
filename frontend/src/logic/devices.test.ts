import assert from "node:assert/strict";
import { test } from "node:test";
import { isAway, leftText, seenText, wayText } from "./devices.ts";

test("only the computer itself counts as here", () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) assert.equal(isAway(host), false);
  for (const host of ["z7-code.a.ts.net", "localhost.a.ts.net", "127.0.0.1.a.net"]) assert.equal(isAway(host), true);
});

test("a code counts down, a device says when it was here", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  assert.equal(leftText("2026-12-12T10:04:05Z", now), "4:05");
  assert.equal(leftText("2026-12-12T10:00:00Z", now), null);
  assert.equal(seenText({ here: true, seenAt: "" }), "Connected now");
  assert.match(seenText({ here: false, seenAt: "2026-12-12T09:00:00Z" }, new Date(now)), /^Last here today at /);
});

test("a problem is told in the words of the server", () => {
  assert.equal(wayText({ state: "problem", problem: "Port taken." }).about, "Port taken.");
  assert.match(wayText({ state: "names-off", problem: null }).about, /Enable HTTPS/);
});
