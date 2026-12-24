// kubectl behind the lock, with made-up sign-in programs in a home of their own. The real ones are never started.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lockAround } from "../../lib/lock.ts";
import { tempHome } from "../../test/tempHome.ts";
import { Kubectl } from "./kubectl.ts";

const skip = process.platform !== "darwin" && "the lock is only on a Mac";
const PLACE = { context: "dev", namespace: "shop" };

/** What the real ones do with files: read what is kept, write next to it, give it its name, and lock it meanwhile. */
const HELPERS: Record<string, { reads: string[]; writes: string[] }> = {
  // SSO: the token of `aws sso login` is renewed in place, and the keys of the role are kept.
  aws: { reads: [".aws/config", ".aws/sso/cache/token.json"], writes: [".aws/sso/cache/token.json", ".aws/cli/cache/role.json"] },
  "aws-iam-authenticator": { reads: [".aws/config"], writes: [".kube/cache/aws-iam-authenticator/credentials.yaml"] },
  "gke-gcloud-auth-plugin": { reads: [".config/gcloud/credentials.db"], writes: [".kube/gke_gcloud_auth_plugin_cache", ".config/gcloud/access_tokens.db", ".config/gcloud/logs/2026.12.23/1.log"] },
  kubelogin: { reads: [".kube/cache/oidc-login/token"], writes: [".kube/cache/oidc-login/token", ".azure/kubelogin/token.json"] },
};

function home() {
  const { dir, cleanup } = tempHome();
  const bin = join(dir, "bin");
  const put = (path: string, text: string, mode = 0o600) => (mkdirSync(dirname(join(dir, path)), { recursive: true }), writeFileSync(join(dir, path), text), chmodSync(join(dir, path), mode));
  // As in a real home: the app's folder is next to the others.
  mkdirSync(join(dir, ".z7-code"));
  writeFileSync(join(dir, ".z7-code/z7.db"), "chats");
  lockAround(join(dir, ".z7-code"), 4310);
  put(".kube/config", "made up");
  // Like kubectl: starts the program of the settings, keeps what the cluster can do in its cache.
  put("bin/kubectl", `#!${process.execPath}
const { execFileSync } = require("node:child_process"), fs = require("node:fs");
const home = process.env.HOME, all = process.argv.slice(2);
if (all.includes("view")) { process.stdout.write(process.env.SIGN_IN ?? ""); process.exit(); }
fs.readFileSync(home + "/.kube/config");
let token;
try { token = JSON.parse(execFileSync(process.env.HELPER, ["get-token"], { stdio: ["ignore", "pipe", "inherit"] })).status.token; }
catch (e) { console.error("Unable to connect to the server: getting credentials: exec: executable " + process.env.HELPER + " failed with exit code " + e.status); process.exit(1); }
fs.mkdirSync(home + "/.kube/cache/discovery/dev", { recursive: true });
fs.writeFileSync(home + "/.kube/cache/discovery/dev/servergroups.json", "{}");
console.log(JSON.stringify({ token }));
`, 0o755);
  const helper = (name: string, body: string) => put(`bin/${name}`, `#!${process.execPath}\nconst fs = require("node:fs"), { dirname } = require("node:path"), home = process.env.HOME + "/";\n${body}`, 0o755);
  return { dir, bin, put, helper, cleanup, kubectl: (name: string, more: NodeJS.ProcessEnv = {}) => new Kubectl({ program: "kubectl", env: { HOME: dir, PATH: `${bin}:/usr/bin:/bin`, HELPER: name, ...more } }) };
}

for (const [name, { reads, writes }] of Object.entries(HELPERS)) {
  test(`behind the lock ${name} finds its sign-in and keeps the new one`, { skip }, async () => {
    const h = home();
    try {
      for (const file of reads) h.put(file, "old");
      h.helper(name, `for (const f of ${JSON.stringify(reads)}) if (fs.readFileSync(home + f, "utf8") !== "old") process.exit(3);
for (const f of ${JSON.stringify(writes)}) {
  fs.mkdirSync(dirname(home + f), { recursive: true });
  fs.writeFileSync(home + f + ".lock", "", { flag: "wx" });
  fs.writeFileSync(home + f + ".tmp", "new", { mode: 0o600 });
  fs.renameSync(home + f + ".tmp", home + f);
  fs.unlinkSync(home + f + ".lock");
}
let closed = "closed";
try { fs.readFileSync(home + ".z7-code/z7.db"); closed = "open"; } catch {}
console.log(JSON.stringify({ status: { token: closed } }));`);
      const { token } = JSON.parse(await h.kubectl(name).ask(["get", "pods"], PLACE)) as { token: string };
      assert.equal(token, "closed", "the lock was really there");
      for (const file of writes) assert.equal(readFileSync(join(h.dir, file), "utf8"), "new", file);
      assert.ok(existsSync(join(h.dir, ".kube/cache/discovery/dev/servergroups.json")));
    } finally {
      h.cleanup();
    }
  });
}

test("a sign-in that ran out says what to run in a terminal", { skip }, async () => {
  const h = home();
  try {
    const says = async (name: string, body: string, signIn: string) => {
      h.helper(name, body);
      const at = performance.now();
      const err = await h.kubectl(name, { SIGN_IN: signIn }).ask(["get", "pods"], PLACE).then(() => assert.fail("it went through"), (e: Error) => e);
      assert.ok(performance.now() - at < 5_000, "it doesn't wait for a browser");
      assert.ok(!/localhost:8000|ABCD-1234|hunter2/.test(err.message));
      return err.message;
    };
    const ended = 'console.error("Error loading SSO Token: Token for shop does not exist"); process.exit(255);';
    assert.match(await says("aws", ended, 'aws\nshop dev\n["eks","get-token","--password","hunter2"]'), /run aws sso login --profile 'shop dev' there/);
    assert.match(await says("aws", ended, '/opt/homebrew/bin/aws\n\n["--profile","other","eks","get-token"]'), /run aws sso login --profile other there/);
    assert.match(await says("gke-gcloud-auth-plugin", "process.exit(1)", "gke-gcloud-auth-plugin\n\n"), /run gcloud auth login there/);
    // These two would wait for the browser for minutes.
    const waits = "setInterval(() => {}, 1000);";
    assert.match(await says("kubelogin", `console.error("Please visit the following URL in your browser: http://localhost:8000/");${waits}`, "kubectl\n\n[\"oidc-login\"]"), /run kubectl --context=dev get namespaces there/);
    assert.match(await says("kubelogin", `console.error("To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ABCD-1234");${waits}`, 'kubelogin\n\n["get-token","--login","azurecli"]'), /run az login there/);
  } finally {
    h.cleanup();
  }
});
