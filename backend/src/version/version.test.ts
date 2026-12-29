import { test } from "node:test";
import assert from "node:assert/strict";
import { Changes } from "../lib/changes.ts";
import { isNewer, RELEASES, Version, type VersionDeps, versionHere } from "./version.ts";

const release = (tag: string, url = `https://github.com/zohaib3249/z7-code/releases/tag/${tag}`) => JSON.stringify({ tag_name: tag, html_url: url });
const version = (said: string, more: Partial<VersionDeps> = {}) => new Version({ now: "0.1.1", runs: "folder", changes: new Changes(), offline: () => false, from: `data:application/json,${encodeURIComponent(said)}`, github: { accounts: () => [], as: () => Promise.reject(new Error("not asked")) } as never, ...more });

test("a version is newer by its numbers, not by its letters", () => {
  for (const [a, b] of [["0.1.2", "0.1.1"], ["v0.10.0", "0.9.9"], ["1.0", "0.9.9"], ["0.1.1.1", "0.1.1"]] as const) assert.equal(isNewer(a, b), true, `${a} ${b}`);
  for (const [a, b] of [["0.1.1", "0.1.1"], ["0.1", "0.1.0"], ["0.1.0", "0.1.1"], ["nightly", "0.1.1"], ["2.0.0-beta", "0.1.1"]] as const) assert.equal(isNewer(a, b), false, `${a} ${b}`);
  assert.match(versionHere(undefined)!, /^\d+\.\d+\.\d+$/);
  assert.equal(versionHere("9.8.7"), "9.8.7");
});

test("it says only what GitHub said: newer, the same, or nothing", async () => {
  const v = version(release("v0.2.0"));
  assert.deepEqual([v.view().newer, v.view().checkedAt], [null, null]);
  assert.equal(await v.look(), true);
  assert.deepEqual(v.view().newer, { version: "0.2.0", url: "https://github.com/zohaib3249/z7-code/releases/tag/v0.2.0" });
  const same = version(release("v0.1.1"));
  assert.equal(await same.look(), true);
  assert.equal(same.view().newer, null);
  assert.notEqual(same.view().checkedAt, null);
  for (const said of [release("v0.2.0", "https://evil.test/x"), "{}", "null", "no json", release("latest")]) assert.equal(await version(said).look(), false, said);
  assert.equal(await version(release("v9.0.0"), { from: null }).look(), false, "never asked where things are tried out");
});

test("it asks as the owner of the repo and as nobody else", async () => {
  const asked: string[] = [];
  const github = (...logins: string[]) => ({ accounts: () => logins.map((login) => ({ host: "github.com", login, state: "ok" })), as: async ({ login }: { login: string }) => (asked.push(login), { code: 0, stdout: release("v0.2.0"), stderr: "" }) }) as never;
  assert.equal(await version("", { from: RELEASES, github: github("someone", "zohaib3249") }).look(), true);
  assert.deepEqual(asked, ["zohaib3249"]);
  assert.equal(await version(release("v0.3.0"), { github: github("someone") }).look(), true);
  assert.deepEqual(asked, ["zohaib3249"]);
});

test("only the Mac app is updated with a line for Terminal", () => {
  const line = (runs: "app" | "folder", platform: NodeJS.Platform) => version("{}", { runs, platform }).view().install;
  assert.match(line("app", "darwin")!, /^gh api .*install-mac\.sh \| bash$/);
  assert.deepEqual([line("app", "linux"), line("folder", "darwin")], [null, null]);
});
