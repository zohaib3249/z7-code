import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { startTestServer } from "../test/wsHarness.ts";
import { lockAround, locked, lockProblem, SAVED_SIGN_INS, SIGN_IN_KEY } from "./lock.ts";
import { bwrapArgs, childHolds, isOver, makeStartFiles, pinned, socketsAt } from "./lockLinux.ts";

const onLinux = { skip: process.platform !== "linux" };
const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-linux-")));
const data = join(top, "app data");
const copy = join(data, "worktrees/shop/b");
const other = join(data, "worktrees/shop/other");
let s: Awaited<ReturnType<typeof startTestServer>> | undefined;

before(async () => {
  for (const d of [copy, other, `${data}-accounts/a`]) mkdirSync(d, { recursive: true });
  writeFileSync(join(data, SIGN_IN_KEY), "THE-KEY");
  writeFileSync(join(data, SAVED_SIGN_INS), "SEALED");
  writeFileSync(join(data, "z7.db"), "CHATS");
  if (process.platform !== "linux") return;
  s = await startTestServer();
  lockAround(data, s.server.port);
});
after(async () => {
  await s?.server.close();
  await s?.runs.shutdown();
  await s?.work.stop();
  rmSync(top, { recursive: true, force: true });
});

const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1518 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11 1 0 100 0 0 10 0
   1: 0100007F:C350 0100007F:1518 01 00000000:00000000 00:00000000 00000000  1000        0 22 1 0 20 4 30 10 -1
   2: 0100007F:C351 0100007F:C350 06 00000000:00000000 00:00000000 00000000     0        0 0 3 0 20 4 30 10 -1
`;

test("whose a connection is comes from the port it was opened from", () => {
  assert.deepEqual(socketsAt(TABLE, 50000), ["22"]);
  assert.deepEqual(socketsAt(TABLE, 5400), ["11"]);
  assert.deepEqual(socketsAt(TABLE, 50001), [], "one that is over belongs to nobody");
  assert.deepEqual(socketsAt("", 1), []);

  const proc = join(top, "proc");
  for (const pid of [7, 8]) mkdirSync(join(proc, `${pid}/fd`), { recursive: true });
  mkdirSync(join(proc, "net"));
  writeFileSync(join(proc, "net/tcp"), TABLE);
  symlinkSync("socket:[22]", join(proc, "7/fd/3"));
  symlinkSync("/dev/null", join(proc, "8/fd/3"));
  const holds = (ours: number, port = 50000) => childHolds(port, (pid) => pid === ours, [7, 8, 9], proc);
  assert.deepEqual([holds(7), holds(8), holds(9), holds(7, 50009)], [true, false, false, false]);
});

test("in the app's folder only the chat's own copy is written, and what is secret is not named at all", () => {
  const args = bwrapArgs({ dataDir: data, open: [copy], hidden: [SIGN_IN_KEY, SAVED_SIGN_INS, "z7.db"], fixed: [], accounts: `${data}-accounts`, servers: join(data, "ssh") });
  const at = (...words: string[]) => args.join("\n").indexOf(words.join("\n"));
  assert.ok(at("--tmpfs", data) > 0 && at("--bind", copy, copy) > at("--tmpfs", data), "the copy lies over the emptied folder");
  assert.ok(at("--ro-bind", `${data}-accounts`) > 0);
  assert.ok(!args.some((a) => a.includes(SIGN_IN_KEY) || a.includes(SAVED_SIGN_INS) || a.endsWith("z7.db")));
  assert.equal(args.at(-1), "--");
  for (const word of ["--unshare-pid", "--die-with-parent"]) assert.ok(args.includes(word));
});

test("folders above what is closed are held in place, from the top down", () => {
  assert.deepEqual(pinned([copy], (p) => p.startsWith(top)), [top, data, join(data, "worktrees"), join(data, "worktrees/shop")]);
});

test("start-up files that are not there are made, and what is there stays", () => {
  const home = join(top, "home");
  mkdirSync(home);
  writeFileSync(join(home, ".bashrc"), "mine");
  makeStartFiles(home, false);
  makeStartFiles(home, false);
  assert.equal(readFileSync(join(home, ".bashrc"), "utf8"), "mine");
  assert.match(readFileSync(join(home, ".bash_profile"), "utf8"), /\.profile/);
  assert.ok(existsSync(join(home, ".config/systemd")) && !existsSync(join(home, ".zshrc")));
});

test("a program that ended is no reason to refuse the page", () => {
  assert.deepEqual(["7 (ps) Z 1 7 7 0", "7 (a) S (b) S 1 7 7 0", "7 (x) Z) S 1 7", ""].map(isOver), [true, false, false, true]);
});

const inside = (command: string, open = [copy]) => {
  const { stdout, stderr } = spawnSync(...locked("sh", ["-c", command], { open, cwd: copy }), { cwd: copy, encoding: "utf8" });
  return stdout + stderr;
};

test("Linux: what is secret can't be read, other chats and start-up files can't be changed, its own copy can", onLinux, () => {
  assert.equal(lockProblem("It"), null);
  const said = inside(`cat '${join(data, SIGN_IN_KEY)}' '${join(data, SAVED_SIGN_INS)}' '${join(data, "z7.db")}'; ls -a '${data}'; echo mine > new; echo x > '${other}/x'; echo x > '${data}/x'; mv '${data}' '${top}/y'; mv '${top}' '${top}2'; echo x >> ~/.bash_profile; mkdir ~/.config/systemd/user; mv ~/.config ~/.config2; touch '${join(import.meta.dirname, "lock.ts")}'; umount '${data}'; echo ended`);
  assert.match(said, /ended/);
  assert.doesNotMatch(said, /THE-KEY|SEALED|CHATS/);
  assert.ok(existsSync(top) && !existsSync(`${top}2`) && !existsSync(join(homedir(), ".config2")) && !existsSync(join(homedir(), ".config/systemd/user")));
  assert.doesNotMatch(readFileSync(join(homedir(), ".bash_profile"), "utf8"), /^x$/m);
  assert.match(said, /lock\.ts.*Read-only/);
  assert.equal(readFileSync(join(copy, "new"), "utf8"), "mine\n");
  assert.ok(!existsSync(join(other, "x")) && !existsSync(join(data, "x")) && existsSync(data));
  assert.equal(readFileSync(join(data, SIGN_IN_KEY), "utf8"), "THE-KEY");
  if (existsSync("/run/docker.sock")) assert.match(inside("test -S /run/docker.sock && echo there || echo closed; test -S /var/run/docker.sock && echo there || echo closed"), /^closed\nclosed\n$/);
  assert.doesNotMatch(inside(`kill -0 ${process.pid} && echo reached`), /reached/, "nothing outside is even seen");
});

test("Linux: what cut itself loose is refused as the page, and is gone with what started it", onLinux, async () => {
  const { PROTOCOL_VERSION } = await import("../../../shared/protocol.ts");
  const port = s!.server.port;
  const script = join(copy, "press.mjs");
  writeFileSync(script, `
import { writeFileSync } from "node:fs";
const ws = new WebSocket("ws://127.0.0.1:${port}/ws?v=${PROTOCOL_VERSION}", { headers: { origin: "http://127.0.0.1:${port}" } });
const end = (what) => { writeFileSync(process.argv[2], what); setInterval(() => {}, 1000); };
ws.onerror = () => end("refused");
ws.onmessage = (e) => JSON.parse(e.data).t === "hello" && end("let in");
await fetch("http://127.0.0.1:${port}/api/health").then((r) => r.status === 200 && end("read"), () => {});
`);
  const until = async (there: () => boolean) => {
    for (let i = 0; i < 100 && !there(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(there());
  };
  const free = spawn(process.execPath, [script, join(copy, "free")], { detached: true, stdio: "ignore" });
  await until(() => existsSync(join(copy, "free")));
  process.kill(-free.pid!, "SIGKILL");

  const agent = spawn(...locked("sh", ["-c", `setsid '${process.execPath}' '${script}' '${join(copy, "held")}' >/dev/null 2>&1 & sleep 60`], { open: [copy], cwd: copy }), { cwd: copy, stdio: "ignore" });
  await until(() => existsSync(join(copy, "held")));
  assert.equal(readFileSync(join(copy, "held"), "utf8"), "refused");
  const left = () => execFileSync("ps", ["-eo", "args="], { encoding: "utf8" }).split("\n").filter((l) => l.includes("press.mjs") && !l.includes("sh -c")).length;
  assert.ok(left() > 0);
  agent.kill("SIGKILL");
  await until(() => left() === 0);
});
