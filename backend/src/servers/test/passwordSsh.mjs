#!/usr/bin/env node
// ssh for a server that takes a password: the throw-away sshd can't (that needs an administrator), so this asks for it as
// ssh does, compares it, and then signs in with a key. FAKE_SSH = { password, key, log }.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const { password, key, log } = JSON.parse(readFileSync(process.env.FAKE_SSH, "utf8"));
let args = process.argv.slice(2);
appendFileSync(log, `${JSON.stringify({ args, env: process.env })}\n`);
if (args.some((a) => a.startsWith("PreferredAuthentications=password"))) {
  const said = spawnSync(process.env.SSH_ASKPASS, ["deploy@shop.example.com's password: "], { encoding: "utf8" }).stdout.replace(/\n$/, "");
  if (said !== password) {
    process.stderr.write("deploy@shop.example.com: Permission denied (publickey,password).\n");
    process.exit(255);
  }
  args = args.map((a) => (a.startsWith("PreferredAuthentications=") ? "PreferredAuthentications=publickey" : a === "PubkeyAuthentication=no" ? "PubkeyAuthentication=yes" : a));
  args.unshift("-i", key);
}
const child = spawn("/usr/bin/ssh", args, { stdio: "inherit" });
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(code ?? 255));
