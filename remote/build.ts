// Makes the helper that lets the user's phone in: `pnpm remote:build`. Needs Go. See main.go here.
// With `--phone` the part inside the Android app instead, see phone/main.go. That needs no Android NDK: it is a program without cgo.
// With `--windows` the one for the Windows app, from any computer: bin/z7-remote.exe.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const HERE = import.meta.dirname;
const PHONE = process.argv.includes("--phone");
const WINDOWS = !PHONE && process.argv.includes("--windows");
/** Android only unpacks and starts what is named like a library. */
const OUT = join(HERE, PHONE ? "../android/app/src/main/jniLibs/arm64-v8a/libz7phone.so" : WINDOWS ? "bin/z7-remote.exe" : "bin/z7-remote");
/** Parts of Tailscale's library that are left out, so nothing can switch them on: above all uploading logs, Funnel and SSH, being an exit node or a way into other networks, and being changed from outside. */
const WITHOUT = ["logtail", "netlog", "serve", "ssh", "webclient", "advertiseexitnode", "advertiseroutes", "useexitnode", "exitnodehealth", "appconnectors", "conn25", "relayserver", "remoteconfig", "clientupdate", "taildrop", "drive", "portlist", "posture", "capture", "debug", "debugportmapper", "doctor", "kube", "aws", "bird", "tap", "tpm", "wakeonlan", "syspolicy", "oauthkey", "identityfederation", "favorites", "cli", "completion", "systray", "runtimemetrics"];

mkdirSync(dirname(OUT), { recursive: true });
try {
  execFileSync("go", ["build", "-trimpath", "-ldflags=-s -w", `-tags=${WITHOUT.map((w) => `ts_omit_${w}`).join(",")}`, "-o", OUT, PHONE ? "./phone" : "."], { cwd: HERE, env: { ...process.env, CGO_ENABLED: "0", ...(PHONE && { GOOS: "android", GOARCH: "arm64" }), ...(WINDOWS && { GOOS: "windows", GOARCH: "amd64" }) }, stdio: "inherit" });
} catch (err) {
  console.error((err as NodeJS.ErrnoException).code === "ENOENT" ? "Go is missing. Install it with: brew install go. Then run this again." : "The helper could not be built. What is wrong stands above.");
  process.exit(1);
}
console.log(`${OUT}  (${Math.round(statSync(OUT).size / 1e6)} MB)`);
