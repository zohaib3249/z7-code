import assert from "node:assert/strict";
import { test } from "node:test";
import { MapNudge, nameIn } from "./nudge.ts";
import { CODE_MAP } from "./tool.ts";

test("a search for a name in the code is told from one for text", () => {
  for (const [pattern, name] of [["class SellingUnit|EACH =", "SellingUnit"], ["def (create|update)\\b|OrderForm", null], ["refund_order", "refund_order"], ["\\bwithTax\\(", "withTax"], ["Orders\\.saveAll", "Orders.saveAll"], ["export function shouldAsk", "shouldAsk"], ["prefetch_related|select_related", "prefetch_related"]] as const) assert.equal(nameIn(pattern), name, pattern);
  for (const text of ["MIDDLEWARE", "shipments", "(?i)password|token", "vendor/policies", "Could not save", "\"shipments\"|create_order"]) assert.equal(nameIn(text), null, text);
});

test("an agent that searches by text for names hears of the map, but not at every search", () => {
  const nudge = new MapNudge();
  const grep = (pattern: string, more: Record<string, string> = {}, helperId = "a") => nudge.note("chat", "/work/shop", { tool: "Grep", input: { pattern, ...more }, helperId });
  assert.match(grep("refund_order")!, /do "show", name "refund_order" says/);
  assert.equal(grep("refund_order"), null);
  assert.match(grep("refund_order", {}, "b")!, /code map/, "each agent by itself");
  for (let i = 0; i < 4; i++) assert.equal(grep("withTax"), null);
  assert.match(grep("withTax")!, /withTax/, "again after several");
  nudge.note("chat", "/work/shop", { tool: CODE_MAP, input: {}, helperId: "c" });
  assert.equal(grep("withTax", {}, "c"), null, "it uses the map");
  assert.equal(grep("Could not save", {}, "d"), null);
  assert.equal(grep("withTax", { path: "/work/shop/src/money.ts" }, "d"), null, "in one file");
  assert.equal(grep("withTax", { glob: "*.md" }, "d"), null, "no code");
  assert.match(grep("withTax", { path: "/work/shop-copy" }, "d")!, /repo "\/work\/shop-copy"/);
});
