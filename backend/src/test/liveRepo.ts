import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A throwaway git repo for the live scripts: real Claude calls never run in a real project. */
export function liveRepo(): { dir: string; cleanup: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-live-")));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=live", "-c", "user.email=live@example.invalid", ...args], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(dir, "note.txt"), "The word is: teapot\n");
  git("add", ".");
  git("commit", "-qm", "start");
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
