import { test } from "node:test";
import assert from "node:assert/strict";
import { clock, clockAt, clockIs } from "../../../shared/clock.ts";
import { twelveHours } from "./clockSetting.ts";

test("the clock is the one of the computer: what is switched on, else what is usual in the region", (t) => {
  const of = (set: Record<string, string>) => twelveHours((key) => set[key] ?? null);
  assert.deepEqual([of({ AppleLocale: "en_PK" }), of({ AppleLocale: "de_DE@currency=EUR" }), of({ AppleLocale: "en_US", AppleICUForce24HourTime: "1" }), of({ AppleLocale: "de_DE", AppleICUForce12HourTime: "1" }), of({ AppleLocale: "no such" })], [true, false, false, true, false]);
  t.after(() => clockIs(false));
  const at = new Date(2026, 11, 23, 19, 5);
  assert.deepEqual([clock(at), clockAt("09:00")], ["19:05", "09:00"]);
  clockIs(true);
  assert.deepEqual([clock(at), clockAt("09:00"), clockAt("00:30"), clockAt("12:00")], ["7:05 pm", "9:00 am", "12:30 am", "12:00 pm"]);
});
