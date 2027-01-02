import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findGh, ghInstall, ghPlaces, makeSshKey, sshKey } from "./setupTools.ts";

test("gh is installed the way each OS does it, or by hand", () => {
  assert.equal(ghInstall("win32", (p) => p === "winget")?.shown, "winget install --id GitHub.cli --exact --silent --accept-source-agreements --accept-package-agreements");
  assert.equal(ghInstall("darwin", (p) => p === "brew")?.shown, "brew install gh");
  assert.equal(ghInstall("darwin", () => false), null, "no Homebrew: from GitHub's page");
  assert.equal(ghInstall("win32", () => false), null);
});

test("a gh that was just installed is found where its installer put it", () => {
  const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", PATH: "" };
  assert.ok(ghPlaces("win32", env).some((p) => p.endsWith(join("GitHub CLI", "gh.exe"))));
  assert.equal(findGh("darwin", { PATH: "" }, (p) => p === "/opt/homebrew/bin/gh"), "/opt/homebrew/bin/gh");
  assert.equal(findGh("darwin", { PATH: "" }, () => false), null);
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
