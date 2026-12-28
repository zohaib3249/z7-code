import assert from "node:assert/strict";
import { test } from "node:test";
import { readRoute } from "./route.ts";
import { findSettings, readSettings, SETTINGS_PAGES, settingsHref, settingsPageOf } from "./settingsPages.ts";

test("each page of Settings has an address that leads back to it; dialogs open over theirs", () => {
  for (const { id } of SETTINGS_PAGES) {
    const route = readRoute(settingsHref(id));
    assert.equal(settingsPageOf(route), id);
  }
  assert.deepEqual([settingsPageOf(readRoute("/skills/rules")), settingsPageOf(readRoute("/repos")), settingsPageOf(readRoute("/inbox"))], ["agents", "team", null]);
  assert.deepEqual(readSettings(["jira"]), { page: "apps", dialog: "jira", which: undefined });
  assert.deepEqual(readSettings(["database", "7"]), { page: "databases", dialog: "database", which: "7" });
  assert.deepEqual(readSettings(["database", "new"]), { page: "databases", dialog: "database", which: "new" });
  assert.equal(readSettings(["tools"]).page, "plugins");
  assert.equal(readSettings(["team-rules"]).page, "team");
  assert.equal(readSettings(["constructor"]).page, "general");
});

test("a setting is found by what is on its page", () => {
  assert.deepEqual(findSettings("batt").map((p) => p.id), ["computer"]);
  assert.deepEqual(findSettings("iphone").map((p) => p.id), ["devices"]);
  assert.deepEqual(findSettings("slack").map((p) => p.id), ["apps"]);
  assert.deepEqual(findSettings("mcp").map((p) => p.id), ["plugins", "mcp"]);
  assert.equal(findSettings(" ").length, SETTINGS_PAGES.length);
  assert.deepEqual(findSettings("nothing like it"), []);
});
