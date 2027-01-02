import { test } from "node:test";
import assert from "node:assert/strict";
import { Changes } from "../lib/changes.ts";
import { systemFor } from "../system/index.ts";
import { isNewer, RELEASES, updateScript, Version, type VersionDeps, versionHere, windowsSetup } from "./version.ts";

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
  const line = (runs: "app" | "folder", platform: NodeJS.Platform) => version("{}", { runs, system: systemFor(platform) }).view().install;
  assert.match(line("app", "darwin")!, /^gh api .*install-mac\.sh \| bash$/);
  assert.deepEqual([line("app", "linux"), line("folder", "darwin")], [null, null]);
});

test("the Windows app puts a newer one in place itself, when the release has its installer", async () => {
  const link = "https://github.com/zohaib3249/z7-code/releases/download/v0.2.0/z7-code-windows.exe";
  const withSetup = JSON.stringify({ tag_name: "v0.2.0", html_url: "https://github.com/zohaib3249/z7-code/releases/tag/v0.2.0", assets: [{ name: "z7-code-mac.dmg", browser_download_url: "https://github.com/zohaib3249/z7-code/releases/download/v0.2.0/z7-code-mac.dmg" }, { name: "z7-code-windows.exe", browser_download_url: link }] });
  const win = version(withSetup, { runs: "app", system: systemFor("win32") });
  await win.look();
  assert.equal(win.view().update, true);
  assert.deepEqual(win.view().newer, { version: "0.2.0", url: "https://github.com/zohaib3249/z7-code/releases/tag/v0.2.0" });
  assert.equal(win.view().install, null);
  const mac = version(withSetup, { runs: "app", system: systemFor("darwin") });
  await mac.look();
  assert.equal("update" in mac.view(), false);
  const none = version(release("v0.2.0"), { runs: "app", system: systemFor("win32") });
  await none.look();
  assert.equal("update" in none.view(), false);
  await assert.rejects(none.update(), /no new version/);
  assert.equal(windowsSetup([{ name: "z7-code-windows.exe", browser_download_url: "https://evil.test/z7-code-windows.exe" }]), null);
  assert.equal(windowsSetup("nonsense"), null);
});

test("the updater closes the app, waits for it, installs without questions and opens the new one", () => {
  const s = updateScript("C:\\Users\\o'neil\\AppData\\Local\\Temp\\z7\\z7-code-windows.exe", 40, 30);
  assert.match(s, /\$setup = 'C:\\Users\\o''neil\\AppData\\Local\\Temp\\z7\\z7-code-windows\.exe'/);
  const order = ["Stop-Process -Id 30 -Force", "Wait-Process -Id 40", "Get-Process -Name 'Z7 Code' | Stop-Process -Force", "-ArgumentList '/S' -Wait", "DisplayIcon", "Remove-Item -LiteralPath $setup"].map((part) => s.indexOf(part));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!)), String(order));
  assert.match(s, /'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Z7Code'/);
});
