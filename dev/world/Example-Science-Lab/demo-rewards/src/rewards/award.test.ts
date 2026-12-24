import assert from "node:assert/strict";
import { test } from "node:test";
import { pointsOf } from "../db/awards.ts";
import { award } from "./award.ts";

test("points add up", async () => {
  await award("ann", "daily_login", 10);
  await award("ann", "first_post", 50);
  assert.equal(await pointsOf("ann"), 60);
});
