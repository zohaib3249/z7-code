#!/usr/bin/env node
// Stands in for GitHub's own program. What it answers is in the JSON file named by FAKE_GH:
// { login?: { name, after?: ms, fail?: text }, accounts: [{ host, login, state?, error?, repos?: [...], fail?: "text for stderr" }], slow?: ms }
// Every call is added to `<that file>.log`, with the token it was given.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { pullApi } from "./fakePulls.mjs";

const file = process.env.FAKE_GH;
const args = process.argv.slice(2);
const token = process.env.GH_TOKEN ?? process.env.GH_ENTERPRISE_TOKEN ?? null;
appendFileSync(`${file}.log`, `${JSON.stringify({ args, token })}\n`);
const world = JSON.parse(readFileSync(file, "utf8"));
const flag = (name) => args[args.indexOf(name) + 1];
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

if (args[0] === "auth" && args[1] === "status") {
  const hosts = {};
  for (const { host = "github.com", login, state = "success", error, active = false } of world.accounts) (hosts[host] ??= []).push({ state, error, active, host, login });
  console.log(JSON.stringify({ hosts }));
} else if (args[0] === "auth" && args[1] === "token") {
  const a = world.accounts.find((x) => x.login === flag("--user"));
  if (!a) fail("no oauth token found");
  console.log(`token-of-${a.login}`);
} else if (args[0] === "auth" && args[1] === "login") {
  const { name, after = 50, fail: refused } = world.login;
  process.stderr.write("! First copy your one-time code: AB12-CD34\n");
  process.stderr.write("Open this URL to continue in your web browser: https://github.com/login/device\n");
  await new Promise((r) => setTimeout(r, after));
  if (refused) fail(refused);
  world.accounts = [...world.accounts.filter((a) => a.login !== name).map((a) => ({ ...a, active: false })), { login: name, active: true, repos: world.login.repos ?? [] }];
  writeFileSync(file, JSON.stringify(world));
} else if (args[0] === "auth" && args[1] === "switch") {
  for (const a of world.accounts) a.active = a.login === flag("--user");
  writeFileSync(file, JSON.stringify(world));
} else if (args[0] === "config") {
  console.log(world.protocol ?? "https");
} else if (args[0] === "api") {
  await new Promise((r) => setTimeout(r, world.slow ?? 0));
  const a = world.accounts.find((x) => `token-of-${x.login}` === token);
  if (!a) fail("gh: Bad credentials (HTTP 401)");
  if (a.fail) fail(a.fail);
  if (pullApi(args, world, a.login, () => (writeFileSync(`${file}.${process.pid}`, JSON.stringify(world)), renameSync(`${file}.${process.pid}`, file)), fail)) process.exit(0);
  for (const r of a.repos ?? []) console.log(JSON.stringify([r.owner, r.name, r.private ?? false, r.archived ?? false, r.fork ?? false, "main", r.pushedAt ?? null, r.push ?? true]));
} else fail(`fake gh does not know: ${args.join(" ")}`);
