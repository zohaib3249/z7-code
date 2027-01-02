// Holds the app to its system layer: only system/ and the few low-level helpers it is built from may look at the OS.
// TODO lists the files that still do it themselves. Move one onto `system` (system/index.ts), then take it off the list:
// the test fails while a file on the list no longer needs to be there, and when a file not on it starts to.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const ASKS = /process\.platform|isWindows\(/;
/** What `system` is made of. */
const LAYER = new Set(["lib/diskUse.ts", "lib/lock.ts", "lib/lockLinux.ts", "lib/netstat.ts", "lib/onWindows.ts", "lib/powershell.ts", "lib/processTree.ts"]);
const TODO = new Set([
  "accounts/signIns.ts",
  "computer/awake.ts",
  "computer/computer.ts",
  "computer/senses.ts",
  "computer/use.ts",
  "database/find/around.ts",
  "database/kube/kubectl.ts",
  "database/kube/localPort.ts",
  "desktop.ts",
  "git/git.ts",
  "github/setupTools.ts",
  "index.ts",
  "language/helpers.ts",
  "language/tools.ts",
  "lib/exec.ts",
  "lib/folders.ts",
  "lib/keychain.ts",
  "lib/shellLine.ts",
  "link/devices.ts",
  "link/helper.ts",
  "plugins/run.ts",
  "preview/environment.ts",
  "preview/launch.ts",
  "preview/look.ts",
  "preview/previews.ts",
  "providers/claude/env.ts",
  "providers/claude/spawn.ts",
  "providers/claude/status.ts",
  "providers/install.ts",
  "providers/others/programs.ts",
  "servers/docker.ts",
  "servers/lan.ts",
  "servers/ssh.ts",
  "terminal/setup.ts",
  "tools/hideRun.ts",
  "tools/servers/client.ts",
  "version/version.ts",
  "workflows/actions.ts",
  "workflows/code.ts",
  "workflows/job.ts",
  "workflows/methods.ts",
  "workflows/process.ts",
  "workflows/versions.ts",
  "workflows/workflows.ts",
  "workspace/archives.ts",
  "workspace/copies.ts",
  "workspace/editing.ts",
  "workspace/outside.ts",
  "workspace/packages.ts",
  "workspace/pythons.ts",
  "workspace/terminals.ts",
  "ws/origin.ts",
  "ws/peer.ts",
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules") return [];
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [relative(ROOT, path)] : [];
  });
}

test("only the system layer asks which OS this is", () => {
  const asking = files(ROOT).filter((f) => !f.startsWith("system/") && !LAYER.has(f) && ASKS.test(readFileSync(join(ROOT, f), "utf8")));
  const fresh = asking.filter((f) => !TODO.has(f));
  assert.deepEqual(fresh, [], `These ask the OS themselves: use system.… from system/index.ts instead`);
  const done = [...TODO].filter((f) => !asking.includes(f));
  assert.deepEqual(done, [], `These no longer ask the OS: take them off TODO in system/guard.test.ts`);
});
