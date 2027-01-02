import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planInstall } from "../system/install.ts";
import { systemFor } from "../system/index.ts";
import { findGh, GH, GIT, makeSshKey, sshKey } from "./setupTools.ts";

test("gh and Git: every way each OS has, tried in order, or by hand", () => {
  const W = "--exact --source winget --accept-source-agreements --accept-package-agreements";
  assert.deepEqual(planInstall(GH, "windows", "powershell", () => true).tries, [`winget install --id GitHub.cli ${W}`, "scoop install gh", "choco install gh -y"]);
  assert.deepEqual(planInstall(GH, "windows", "powershell", (p) => p === "choco").tries, ["choco install gh -y"]);
  assert.equal(planInstall(GH, "mac", "posix", (p) => p === "brew").line, "brew install gh");
  const noBrew = planInstall(GH, "mac", "posix", () => false);
  assert.equal(noBrew.line, null, "no Homebrew: from GitHub's page");
  assert.match(noBrew.note!, /Homebrew.*cli\.github\.com/);
  assert.deepEqual(planInstall(GH, "linux", "posix", () => true).tries, ["brew install gh", "sudo apt install -y gh"]);
  assert.deepEqual(planInstall(GIT, "windows", "powershell", () => true).tries, [`winget install --id Git.Git ${W}`, "scoop install git", "choco install git -y"]);
  assert.equal(planInstall(GIT, "mac", "posix", () => false).line, "xcode-select --install", "a Mac: Apple's developer tools, as before");
  assert.deepEqual(planInstall(GIT, "linux", "posix", () => true).tries, ["sudo apt install -y git"]);
});

test("a gh that was just installed is found where its installer put it", () => {
  const mac = systemFor("darwin");
  assert.ok(mac.setup.packageFolders("/h").includes("/opt/homebrew/bin"));
  assert.ok(systemFor("win32").setup.packageFolders("C:\\Users\\a", { ProgramFiles: "C:\\Program Files" }).includes("C:\\Program Files\\GitHub CLI"));
  const folder = mkdtempSync(join(tmpdir(), "z7-gh-"));
  try {
    writeFileSync(join(folder, "gh"), "");
    assert.equal(findGh({ PATH: folder }, mac), join(folder, "gh"), "the PATH first, then where installers put it");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an SSH key is made once, and one that is there stays as it is", async () => {
  const home = mkdtempSync(join(tmpdir(), "z7-ssh-"));
  try {
    assert.equal(sshKey(home).publicKey, null);
    const made = await makeSshKey(home);
    assert.match(made.publicKey ?? "", /^ssh-ed25519 /);
    assert.equal((await makeSshKey(home)).publicKey, made.publicKey, "not made again");
    const other = mkdtempSync(join(tmpdir(), "z7-ssh-"));
    mkdirSync(join(other, ".ssh"));
    writeFileSync(join(other, ".ssh", "id_ed25519.pub"), "ssh-ed25519 AAAA mine\n");
    writeFileSync(join(other, ".ssh", "id_ed25519"), "secret");
    assert.equal((await makeSshKey(other)).publicKey, "ssh-ed25519 AAAA mine");
    rmSync(other, { recursive: true, force: true });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
