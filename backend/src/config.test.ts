import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PORT, readConfig } from "./config.ts";
import { RELEASES } from "./version/version.ts";

test("settings come from the environment; without a path the bundled Claude is used", () => {
  const plain = readConfig({});
  assert.deepEqual([plain.port, plain.claudePath], [DEFAULT_PORT, undefined]);
  assert.equal(readConfig({ Z7_CLAUDE_PATH: "" }).claudePath, undefined);
  assert.deepEqual(readConfig({ Z7_PORT: "4391", Z7_HOME: "/data", Z7_CLAUDE_PATH: "/bin/claude" }), { port: 4391, dataDir: "/data", claudePath: "/bin/claude", ghPath: "gh", gitBase: undefined, keychainPath: undefined, trashPath: undefined, kubectlPath: undefined, awsPath: undefined, dockerBin: undefined, sshPath: undefined, lan: undefined, downloadsPath: undefined, slackBase: undefined, googleBase: undefined, googleClient: undefined, computerFile: undefined, aroundFile: undefined, devicesPort: 4320, helperPath: undefined, pageDir: undefined, extensionsUrl: undefined, releasesUrl: RELEASES });
  assert.equal(readConfig({ Z7_GIT_BASE: "http://127.0.0.1:1" }).releasesUrl, null, "a made-up GitHub is never mixed with the real one");
  assert.throws(() => readConfig({ Z7_PORT: "x" }), /whole number/);
});
