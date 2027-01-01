import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComputerView } from "../../../shared/computer.ts";
import type { CopyRow } from "../../../shared/protocol.ts";
import { asleep, awakeText, batteryText, biggest, diskText, lidText, networkText, percentText, restOf } from "./computer.ts";
import { goesOnText, heldText, letGoText } from "./limits.ts";

const view = (patch: Partial<ComputerView> = {}): ComputerView => ({ awake: { on: false, why: null, problem: null, lid: null }, battery: { percent: 60, onPower: true, lowPower: null }, network: { state: "ok", since: null, until: null }, disk: null, memory: null, fewer: null, line: null, ...patch });

test("what keeping it awake does right now", () => {
  assert.equal(awakeText(view({ awake: { on: true, why: "2 agents work", problem: null, lid: null } }), "work"), "Awake now: 2 agents work");
  assert.equal(awakeText(view({ awake: { on: true, why: null, problem: null, lid: null } }), "always"), "Awake now");
  assert.equal(awakeText(view(), "work"), "May sleep now: nothing is at work");
  assert.match(awakeText(view({ awake: { on: false, why: "1 agent works", problem: null, lid: null } }), "never"), /also in the middle of work/);
  assert.match(awakeText(view({ battery: { percent: 9, onPower: false, lowPower: false } }), "always"), /battery is too low/);
});

test("battery, connection and disk in words", () => {
  assert.equal(batteryText(view({ battery: { percent: 19, onPower: false, lowPower: true }, fewer: { most: 2, why: "" } })), "19% now, on battery and saving power. At most 2 agents work at once until it has power");
  const since = new Date(2026, 11, 23, 14, 5).toISOString();
  assert.match(networkText({ network: { state: "claude", since, until: null } }).text, /^Claude can’t be reached since 14:05\. It is checked again/);
  assert.match(networkText({ network: { state: "offline", since, until: new Date(2026, 11, 23, 14, 10).toISOString() } }).text, /tried again at 14:10\. A VPN/);
  assert.deepEqual(diskText({ free: 18.24e9, level: "ok" }), { text: "18.2 GB free", bad: false });
});

test("the copies that take the most, without those an agent needs", () => {
  const c = (path: string, bytes: number | null, busy = false) => ({ path, bytes, busy }) as CopyRow;
  assert.deepEqual(biggest([c("a", 5), c("b", 9, true), c("c", null), c("d", 7), c("e", 1), c("f", 2)]).map((x) => x.path), ["d", "a", "f"]);
});

test("a stop by this computer names what ends it", () => {
  const hold = { why: "battery", text: "Low.", since: "", until: null, ends: "it has power again", waits: false } as const;
  assert.equal(goesOnText(hold, 0), "They go on by themselves once it has power again.");
  assert.equal(heldText(hold, "still", 0), "New messages here wait until it has power again.");
  assert.match(letGoText([hold])!, /may switch off/);
});

test("the lid: what it does now, and what it says beside it", () => {
  assert.match(lidText({ on: false, problem: null }), /password once/);
  assert.match(lidText({ on: true, problem: null }), /gives the permission back/);
  assert.equal(lidText({ on: true, problem: "It broke." }), "It broke.");
  assert.match(asleep(false), /^Closing the lid/);
  assert.match(asleep(true), /^Nothing runs/);
  assert.match(lidText({ on: false, problem: null }, true), /lid do nothing/);
  assert.match(asleep(false, true), /power settings of Windows.*The computer also stays awake/);
  assert.match(awakeText(view({ windows: true }), "never"), /^Sleeps as set in the power settings of Windows/);
});

test("what is in use, in words", () => {
  assert.deepEqual([0, 0.4, 1.2, 99.6].map(percentText), ["0%", "under 1%", "1%", "100%"]);
  assert.equal(restOf(10, 12), 0);
});
