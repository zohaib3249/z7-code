// The whole app with everything around it made up: `pnpm try`, see README.md here.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildCluster } from "./cluster.mjs";
import { buildWorld, HERE } from "./fresh.mjs";

const REPO = join(import.meta.dirname, "..");
const BACKEND = join(REPO, "backend");
const FAKES = join(BACKEND, "src/test");
const TRY = join(homedir(), ".z7-code-dev/try");
const PIDS = join(TRY, "pids.json");
const LOCK = join(TRY, "busy");
const PAGE = "http://127.0.0.1:5310";

/** Nothing of the user's own comes along: no tokens, no other settings of the app. */
const kept = Object.fromEntries(["PATH", "LANG", "TERM", "TMPDIR", "USER", "LOGNAME", "SHELL"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const env = {
  ...kept,
  HOME: join(TRY, "home"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  Z7_PORT: "4310",
  Z7_HOME: join(TRY, "data"),
  Z7_GIT_BASE: "http://127.0.0.1:4395",
  Z7_SLACK_BASE: "http://127.0.0.1:4778/",
  Z7_GOOGLE_BASE: "http://127.0.0.1:4779",
  Z7_GH_PATH: join(FAKES, "fakeGh.mjs"),
  FAKE_GH: join(TRY, "gh.json"),
  Z7_CLAUDE_PATH: join(FAKES, "fakeClaudeCli.mjs"),
  // The made-up Claude really asks the MCP servers of a chat.
  FAKE_CLAUDE_CONNECTS: "1",
  FAKE_ARTIFACTS: join(TRY, "artifacts.json"),
  Z7_KEYCHAIN_PATH: join(FAKES, "fakeSecurity.mjs"),
  FAKE_KEYCHAIN: join(TRY, "keychain.json"),
  Z7_KUBECTL_PATH: join(BACKEND, "src/database/kube/test/fakeKubectl.mjs"),
  FAKE_KUBECTL: join(TRY, "cluster/cluster.json"),
  // Never the real network.
  Z7_LAN: "127.0.0.1",
  Z7_AWS_PATH: join(BACKEND, "src/servers/test/fakeAws.mjs"),
  Z7_DOCKER_BIN: join(BACKEND, "src/servers/test/docker"),
  FAKE_DOCKER: join(TRY, "docker.json"),
  Z7_DOWNLOADS_PATH: join(TRY, "home/Downloads"),
  Z7_TRASH_PATH: join(FAKES, "fakeTrash.mjs"),
  FAKE_TRASH: join(TRY, "trash"),
  Z7_COMPUTER_FILE: join(TRY, "computer.json"),
  // There is always a newer version to get.
  Z7_RELEASES_URL: `data:application/json,${encodeURIComponent(JSON.stringify({ tag_name: "v9.0.0", html_url: "https://github.com/zohaib3249/z7-code/releases/tag/v9.0.0" }))}`,
};
/** The page "Databases" has a SQLite file in any case, and Postgres where it is installed. */
const POSTGRES = { bin: "/Library/PostgreSQL/16/bin", port: "5439" };
const PARTS = [
  ...(existsSync(join(POSTGRES.bin, "initdb")) ? [{ name: "postgres", port: Number(POSTGRES.port), cwd: BACKEND, args: [join(import.meta.dirname, "postgres.mjs"), TRY, POSTGRES.port, POSTGRES.bin] }] : []),
  { name: "jira", port: 4777, cwd: BACKEND, args: [join(FAKES, "fakeJira.ts"), "4777"] },
  { name: "slack", port: 4778, cwd: BACKEND, args: [join(FAKES, "fakeSlack.ts"), "4778"] },
  { name: "google", port: 4779, cwd: BACKEND, args: [join(FAKES, "fakeGoogle.ts"), "4779"] },
  { name: "git", port: 4395, cwd: BACKEND, args: [join(import.meta.dirname, "hub.mjs"), join(TRY, "hub"), "4395"] },
  { name: "sshd", port: 4322, cwd: BACKEND, args: [join(import.meta.dirname, "sshd.ts"), join(TRY, "servers"), "4322"] },
  { name: "backend", port: 4310, cwd: BACKEND, args: [join(BACKEND, "src/index.ts")] },
  { name: "page", port: 5310, cwd: join(REPO, "frontend"), args: [join(REPO, "frontend/node_modules/vite/bin/vite.js"), "--strictPort"] },
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};
const readPids = () => (existsSync(PIDS) ? JSON.parse(readFileSync(PIDS, "utf8")) : {});
const answers = (port) =>
  new Promise((r) => {
    const s = createConnection({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), r(true)));
    s.once("error", () => r(false));
  });

/** A number is used again by the computer, so look what is behind it: our script, in our folder. */
function isOurs(part, pid) {
  const command = run("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)]);
  const folder = run("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  return command.includes(part.args.join(" ")) && folder.split("\n").includes(`n${part.cwd}`);
}

async function stop(parts) {
  const pids = readPids();
  // The backend first: it still tells the others that it goes.
  for (const part of [...parts].sort((a, b) => Number(b.name === "backend") - Number(a.name === "backend"))) {
    const pid = pids[part.name];
    if (pid && isOurs(part, pid)) {
      process.kill(pid, "SIGTERM");
      for (let i = 0; i < 100 && isOurs(part, pid); i += 1) await wait(100);
      if (isOurs(part, pid)) process.kill(pid, "SIGKILL");
    }
    delete pids[part.name];
  }
  if (existsSync(TRY)) writeFileSync(PIDS, JSON.stringify(pids));
}

async function start(parts) {
  const pids = readPids();
  for (const part of parts) {
    if (pids[part.name] && isOurs(part, pids[part.name])) continue;
    if (part.name === "backend") {
      addDatabases(pids);
      addSessions();
      addServers();
      buildCluster(join(TRY, "cluster"), Number(POSTGRES.port));
    }
    if (await answers(part.port)) throw new Error(`Port ${part.port} is used by another program, so "${part.name}" can't start. See which one with: lsof -nP -iTCP:${part.port} -sTCP:LISTEN`);
    const log = openSync(join(TRY, `${part.name}.log`), "w");
    const child = spawn(process.execPath, part.args, { cwd: part.cwd, env, detached: true, stdio: ["ignore", log, log] });
    child.unref();
    pids[part.name] = child.pid;
    writeFileSync(PIDS, JSON.stringify(pids));
    for (let i = 0; !(await answers(part.port)); i += 1) {
      if (i === 200 || child.exitCode !== null) throw new Error(`"${part.name}" did not start. It said:\n${readFileSync(join(TRY, `${part.name}.log`), "utf8").slice(-1500)}`);
      await wait(100);
    }
    if (part.name === "jira") await addTickets();
  }
}

/** Once; also into a try that was built before there were databases. */
function addDatabases(pids) {
  const done = join(TRY, "databases");
  if (existsSync(done)) return;
  execFileSync(process.execPath, [join(import.meta.dirname, "databases.ts"), TRY, ...(pids.postgres ? [POSTGRES.port] : [])], { cwd: BACKEND, env, stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(done, new Date().toISOString());
}

/** The same for what was said to Claude in the terminal. */
function addSessions() {
  const done = join(TRY, "sessions");
  if (existsSync(done)) return;
  execFileSync(process.execPath, [join(import.meta.dirname, "sessions.ts"), join(TRY, "home")], { cwd: BACKEND, env, stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(done, new Date().toISOString());
}

/** The same for the page "Servers": they are all the one made-up server. */
function addServers() {
  const done = join(TRY, "servers/saved");
  if (existsSync(done)) return;
  execFileSync(process.execPath, [join(import.meta.dirname, "servers.ts"), join(TRY, "servers"), "4322"], { cwd: BACKEND, env, stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(done, new Date().toISOString());
}

/** The made-up Jira forgets everything when it stops. */
async function addTickets() {
  const post = (what, body) => fetch(`http://127.0.0.1:4777/test/${what}`, { method: "POST", body: JSON.stringify(body) });
  const { tickets, said } = JSON.parse(readFileSync(join(import.meta.dirname, "world/tickets.json"), "utf8"));
  for (const { dueIn, ...t } of tickets) await post("add", { ...t, ...(dueIn === undefined ? {} : { due: new Date(Date.now() + dueIn * 86_400_000).toISOString().slice(0, 10) }) });
  for (const s of said) await post("say", s);
}

async function fresh() {
  await stop(PARTS);
  // Deleted only after it has another name: a crash halfway leaves no half world behind.
  const old = `${TRY}-old-${process.pid}`;
  if (existsSync(TRY)) renameSync(TRY, old);
  rmSync(old, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(join(TRY, "home/Downloads"), { recursive: true });
  mkdirSync(LOCK);
  buildWorld(TRY);
  cpSync(join(import.meta.dirname, "world/artifacts.json"), join(TRY, "artifacts.json"));
  const last = (p) => p.name === "backend" || p.name === "page";
  await start(PARTS.filter((p) => !last(p)));
  execFileSync(process.execPath, [join(import.meta.dirname, "connect.ts"), ...HERE.map((r) => r.split("/")[1])], { cwd: BACKEND, env, stdio: ["ignore", "inherit", "inherit"] });
  await start(PARTS.filter(last));
  writeFileSync(join(TRY, "built"), new Date().toISOString());
}

const [what = "start", only] = process.argv.slice(2);
const chosen = only === undefined ? PARTS : PARTS.filter((p) => p.name === only);
if (!["start", "restart", "stop", "fresh"].includes(what) || chosen.length === 0 || (what === "fresh" && only)) {
  console.log(`pnpm try            start (the first time: build it)\npnpm try restart    stop and start; "restart backend" does only that part\npnpm try stop\npnpm try fresh      throw all its data away and build it new\n\nParts: ${PARTS.map((p) => p.name).join(", ")}`);
  process.exit(1);
}
mkdirSync(TRY, { recursive: true });
// Two at once would start everything twice.
for (let i = 0; ; i += 1) {
  try {
    mkdirSync(LOCK);
    break;
  } catch {
    if (Date.now() - statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs > 180_000) rmSync(LOCK, { recursive: true, force: true });
    else if (i === 0) console.log("Somebody else is starting or stopping it. Waiting…");
    await wait(500);
  }
}
try {
  if (what === "fresh" || (what !== "stop" && !existsSync(join(TRY, "built")))) await fresh();
  else {
    if (what !== "start") await stop(chosen);
    // The backend comes with its Postgres, also in a try from before there was one.
    if (what !== "stop") await start(only === "backend" ? PARTS.filter((p) => p.name === "postgres" || p.name === "sshd" || p.name === "backend") : chosen);
  }
  console.log(what === "stop" ? "Stopped." : `Ready: ${PAGE}   (data and logs: ${TRY})`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  rmSync(LOCK, { recursive: true, force: true });
}
