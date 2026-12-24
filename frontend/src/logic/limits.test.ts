import assert from "node:assert/strict";
import { test } from "node:test";
import type { Hold, LimitsView } from "../../../shared/limits.ts";
import { askedText, dollarText, goesOnText, heldText, letGoText, level, longText, markText, percentText, readMark, resetText, shownWindows, stopsNow } from "./limits.ts";
import { readRoute } from "./route.ts";

const now = new Date(2026, 11, 23, 14, 5).getTime();
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString();
const hold = (patch: Partial<Hold> = {}): Hold => ({ why: "five_hour", text: "Stopped.", since: at(23, 14), until: at(23, 16, 10), waits: false, ...patch });
const windows = [{ id: "five_hour", name: "5-hour limit", percent: 91.6, resetsAt: at(23, 16, 10), at: at(23, 14) }, { id: "seven_day", name: "Weekly limit", percent: null, resetsAt: null, at: at(23, 14) }] satisfies LimitsView["windows"];

test("how long and how much, as people say it", () => {
  const MIN = 60_000;
  assert.deepEqual([0, 5 * MIN, 120 * MIN, 125 * MIN, 1440 * MIN, 1440 * 2 * MIN + 240 * MIN].map(longText), ["1 min", "5 min", "2 h", "2 h 5 min", "1 day", "2 days 4 h"]);
  assert.deepEqual([0, 0.004, 3.2, 25].map(dollarText), ["$0", "under $0.01", "$3.20", "$25"]);
  assert.deepEqual([0, 45.9, 99.7, 100, 103.4].map(percentText), ["0%", "45%", "99%", "100%", "103%"], "not full before it is");
});

test("a bar is full at the mark and warns before it", () => {
  assert.deepEqual([84, 85, 90, 97].map((n) => level(n, 90, 85)), ["ok", "near", "full", "full"]);
});

test("when a window starts again: with the day when it is not today, and honest when it is not known", () => {
  assert.equal(resetText({ percent: 46, resetsAt: at(23, 16, 10) }, now), "Starts again at 16:10, in 2 h 5 min.");
  assert.equal(resetText({ percent: 46, resetsAt: at(24, 9) }, now), "Starts again tomorrow at 09:00, in 18 h 55 min.");
  assert.match(resetText({ percent: 46, resetsAt: at(26, 21) }, now), /^Starts again on Saturday 26 December at 21:00, in 3 days 6 h\.$/);
  assert.match(resetText({ percent: null, resetsAt: null }, now), /started again/);
  assert.match(resetText({ percent: 3, resetsAt: null }, now), /didn’t say/);
});

test("how old the number is", () => {
  assert.equal(askedText(undefined, false, now), null);
  assert.equal(askedText(undefined, true, now), "Asking Claude how much is used…");
  assert.equal(askedText(at(23, 14, 5), false, now), "Read from Claude just now.");
  assert.equal(askedText(at(23, 14), true, now), "Read from Claude 5 min ago. Asking again…");
});

test("a percent that stops everything right now is asked first, others are just saved", () => {
  assert.equal(stopsNow({ windows }, { stopAtFiveHours: 90 }), "91% of Claude’s 5-hour limit is used already, so all agents stop right now.");
  assert.equal(stopsNow({ windows }, { stopAtFiveHours: 95 }), null);
  assert.equal(stopsNow({ windows }, { stopAtFiveHours: null }), null);
  assert.equal(stopsNow({ windows }, { stopAtFiveHours: Number.NaN }), null, "the server says what is wrong with it");
  assert.equal(stopsNow({ windows }, { stopAtWeek: 1 }), null, "not known yet");
});

test("below the field: that it counts once, and what it did", () => {
  assert.match(markText(null, undefined, now), /^Stops all agents once at the percent you set, then/);
  assert.equal(markText(80, { mark: 70, at: at(23, 9) }, now), "Stops all agents once at 80%, then this is empty again.");
  assert.equal(markText(null, { mark: 80, at: at(23, 9, 10) }, now), "Stopped at 80% today at 09:10. Set a new one if you want.");
  assert.match(markText(null, { mark: 80, at: at(22, 16, 10) }, now), /80% yesterday at 16:10\./);
  assert.match(markText(null, { mark: 80, at: at(19, 16, 10) }, now), /80% on Saturday 19 December at 16:10\./);
  assert.deepEqual(["80", " 80 % ", "80,5", "", "x"].map(readMark), [80, 80, 80.5, Number.NaN, Number.NaN]);
});

test("both limits can be set before Claude said a number, and not at all where it gives none", () => {
  assert.deepEqual(shownWindows({ windows: [], works: true }).map((w) => [w.id, w.percent]), [["five_hour", null], ["seven_day", null]]);
  assert.deepEqual(shownWindows({ windows: [{ ...windows[0]!, id: "x" }, windows[0]!], works: true }).map((w) => w.id), ["five_hour", "seven_day", "x"]);
  assert.deepEqual(shownWindows({ windows: [], works: false }), []);
});

test("what is stopped says when it goes on, and never promises what waits for the user", () => {
  assert.equal(goesOnText(hold(), now), "They go on by themselves at 16:10.");
  assert.equal(goesOnText(hold({ waits: true }), now), "They go on when you say so.");
  assert.equal(heldText(hold(), "still", now), "New messages here wait until 16:10.");
  assert.equal(heldText(hold({ until: at(24, 0) }), "works", now), "Claude stops after the step it is at, until tomorrow at 00:00.");
  assert.equal(heldText(hold({ why: "you", until: null, waits: true }), "asks", now), "Claude stops after your answer, until you let it go on.");
});

test("letting go on asks nothing about a limit: that one was for once", () => {
  assert.equal(letGoText([hold(), hold({ why: "you", until: null, waits: true })]), null);
  assert.match(letGoText([hold({ why: "battery" })])!, /may switch off/);
});

test("the page has an address", () => {
  assert.deepEqual(readRoute("/limits"), { page: "limits", rest: [] });
});
