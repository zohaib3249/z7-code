// A device comes in through a made-up helper on 127.0.0.1. Nothing here listens on a network or asks Tailscale.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { lockAround, locked } from "../lib/lock.ts";
import { newStore } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { Devices } from "./devices.ts";
import { nameOf } from "./door.ts";
import { PAIR_PAGE } from "./pairPage.ts";
import { Pairing } from "./pairing.ts";

const HELPER = join(import.meta.dirname, "../test/fakeHelper.mjs");
const HOST = "z7-code.made-up.ts.net";
const ORIGIN = `https://${HOST}`;
const home = tempHome();
const free = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });

let [door, outside] = [0, 0];
let devices: Devices;
let s: Awaited<ReturnType<typeof startTestServer>>;
const db = newStore().db;

before(async () => {
  [door, outside] = [await free(), await free()];
  // Helpers get a clean environment, so the made-up one is told through a small program around it.
  const { writeFileSync, chmodSync } = await import("node:fs");
  writeFileSync(join(home.dir, "helper"), `#!/bin/sh\nexport FAKE_HELPER_PORT=${outside} FAKE_HELPER_PLAIN=1 FAKE_HELPER=${join(home.dir, "state.json")}\nexec "${process.execPath}" "${HELPER}"\n`);
  chmodSync(join(home.dir, "helper"), 0o755);
  lockAround(home.dir, 1, door);
  await fresh();
});
after(async () => {
  await devices.stop();
  await s.server.close();
  await s.runs.shutdown();
  await s.work.stop();
  home.cleanup();
});
beforeEach(() => devices.uninvite());

/** The app starts, with the devices it had. */
async function fresh() {
  const { Changes } = await import("../lib/changes.ts");
  devices = new Devices({ db, changes: new Changes(), dataDir: home.dir, port: door, helper: join(home.dir, "helper") });
  s = await startTestServer({}, { devices });
  await devices.start();
}
const until = async (is: () => boolean) => {
  for (let i = 0; !is(); i++) {
    if (i > 200) throw new Error("it never came to that");
    await new Promise((r) => setTimeout(r, 25));
  }
};
async function on() {
  if (!devices.view().on) await devices.turn(true);
  await until(() => devices.view().state === "ready");
}

interface Got { status: number; headers: Record<string, string | string[] | undefined>; text: string }
/** As a browser would, through the helper. */
function ask(path: string, { method = "GET", headers = {}, body, port = outside }: { method?: string; headers?: Record<string, string>; body?: string; port?: number } = {}): Promise<Got> {
  return new Promise((done, no) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d)).on("end", () => done({ status: res.statusCode!, headers: res.headers, text }));
    });
    r.on("error", no);
    r.end(body);
  });
}
const post = (path: string, body: object = {}, headers: Record<string, string> = {}) => ask(path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const cookies = (r: Got) => (r.headers["set-cookie"] as string[] | undefined ?? []).map((c) => c.split(";")[0]!).join("; ");
const state = (r: Got) => (JSON.parse(r.text) as { state: string }).state;

/** All the way; gives the cookie of the device. */
async function pair(): Promise<string> {
  await on();
  devices.invite();
  const { link, code } = devices.view().invite!;
  const asked = await post("/pair/ask", { end: link.split("#")[1], code: code.toLowerCase() }, { "user-agent": "Mozilla/5.0 (iPhone) Safari/604.1" });
  assert.equal(state(asked), "asked");
  const cookie = cookies(asked);
  assert.equal(state(await post("/pair/wait", {}, { cookie })), "asked");
  assert.equal(devices.view().ask!.name, "annas-phone, Safari");
  devices.answer(devices.view().ask!.id, true);
  const yes = await post("/pair/wait", {}, { cookie });
  assert.equal(state(yes), "yes");
  assert.match(String(yes.headers["set-cookie"]), /__Host-z7=[^;]+; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Strict/);
  assert.equal(state(await post("/pair/wait", {}, { cookie })), "no", "a yes is given out once");
  return cookies(yes).split("; ").find((c) => c.startsWith("__Host-z7="))!;
}
const socket = (cookie: string, headers: Record<string, string> = {}) => TestClient.open(`ws://127.0.0.1:${outside}/ws?v=1`, { origin: ORIGIN, cookie, ...headers });
const call = async (c: TestClient, method: string, params: object = {}) => {
  c.send({ t: "req", id: "1", method, params } as never);
  return (await c.waitFor((m) => m.t === "res")) as { ok: boolean; error?: { message: string } };
};

test("off, nothing listens and no helper runs", async () => {
  assert.equal(devices.view().state, "off");
  await assert.rejects(ask("/"));
  await assert.rejects(ask("/", { port: door }));
});

test("link, code and yes let a device in; it can do what the page can, but nothing about devices", async () => {
  const cookie = await pair();
  const c = await socket(cookie);
  assert.equal(devices.view().devices[0]!.here, true);
  // Reached its handler: only for the page, and a device counts as that.
  assert.match((await call(c, "code.create", { threadId: "nope", path: "a", kind: "file" })).error!.message, /chat/i);
  for (const method of ["devices.get", "devices.invite", "devices.turn", "devices.answer", "devices.remove", "tools.save", "guardrails.save", "jira.connect"]) {
    c.frames.length = 0;
    assert.match((await call(c, method, { on: false })).error!.message, /only be done on the computer itself/, method);
  }
  c.close();
  await until(() => !devices.view().devices[0]!.here);
  assert.equal((await ask("/api/health", { headers: { cookie } })).status, 200);
});

test("without a secret there is only the page for the code", async () => {
  await on();
  const page = await ask("/chat/1");
  assert.match(page.text, /Type the code/);
  assert.match(String(page.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal((await ask("/api/health")).status, 401);
  assert.equal((await ask("/api/health", { headers: { cookie: "__Host-z7=a.b" } })).status, 401);
  assert.equal((await ask("/assets/index.js")).status, 401);
  assert.equal((await post("/api/attachments")).status, 401);
  await assert.rejects(socket(""));
});

test("a wrong address, another website or another machine of the network gets nothing, also with the secret", async () => {
  const cookie = await pair();
  assert.equal((await ask("/", { headers: { cookie, "x-host": "evil.test" } })).status, 404);
  assert.equal((await post("/api/attachments", {}, { cookie, origin: "https://other.made-up.ts.net" })).status, 403);
  assert.equal((await ask("/api/attachments/1", { headers: { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" } })).status, 403);
  assert.equal((await ask("/api/attachments/1", { headers: { cookie, "sec-fetch-site": "same-origin", "sec-fetch-mode": "no-cors" } })).status, 404);
  await assert.rejects(socket(cookie, { origin: "https://evil.test" }));
  await assert.rejects(TestClient.open(`ws://127.0.0.1:${outside}/ws?v=1`, { cookie }), "no origin");
  devices.invite();
  const { link, code } = devices.view().invite!;
  assert.equal((await post("/pair/ask", { end: link.split("#")[1], code }, { origin: "https://evil.test" })).status, 404);
});

test("only the helper is answered, not a program that finds the port", async () => {
  const cookie = await pair();
  for (const headers of [{}, { cookie }, { cookie, "x-z7-helper": "made up" }] as Record<string, string>[]) {
    const got = await ask("/", { port: door, headers: { host: HOST, ...headers } });
    assert.deepEqual([got.status, got.text], [404, ""]);
  }
  assert.equal((await ask("/", { headers: { cookie, "x-no-secret": "1" } })).status, 404);
});

test("the link alone or the code alone is not enough, and both refusals look alike", async () => {
  await on();
  devices.invite();
  const { link, code } = devices.view().invite!;
  const end = link.split("#")[1]!;
  const [noCode, noEnd, nothing, much] = await Promise.all([post("/pair/ask", { end, code: "AAAA-AAAA" }), post("/pair/ask", { end: "AAAAAAAAAA", code }), post("/pair/ask", {}), post("/pair/ask", { end, code: "A".repeat(5000) }).catch(() => null)]);
  assert.deepEqual([noCode.text, noEnd.text, nothing.text], Array(3).fill('{"state":"refused"}'));
  assert.equal(much, null, "too long is cut off");
  assert.equal(devices.view().ask, null);
  assert.equal(state(await post("/pair/ask", { end, code })), "asked", "the user still gets in");
  assert.equal(state(await post("/pair/ask", { end, code })), "refused", "once");
  devices.answer(devices.view().ask!.id, false);
});

test("the Android app is named as that, and its page leads to the scanner or into the app", async () => {
  assert.equal(nameOf({ headers: { "user-agent": "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140.0 Mobile Safari/537.36 Z7CodeApp", "x-z7-device": "z7-code-pixel-8" } } as unknown as IncomingMessage), "z7-code-pixel-8, Z7 Code app");
  // The script as a browser runs it, up to the first thing it asks the server.
  const lead = (agent: string, hash: string) => {
    const els: Record<string, { href?: string; hidden?: boolean }> = {};
    const $ = (id: string) => (els[id] ??= Object.assign({ hidden: true }, { focus() {}, addEventListener() {} }));
    const script = /<script>([^]*)<\/script>/.exec(PAIR_PAGE)![1]!;
    new Function("document", "location", "navigator", "fetch", "addEventListener", script)({ getElementById: $ }, { hash, hostname: HOST, href: `${ORIGIN}/${hash}` }, { userAgent: agent }, () => new Promise(() => {}), () => {});
    return els.app!.hidden ? null : els.app!.href;
  };
  assert.equal(lead("Android Z7CodeApp", ""), "z7-code://scan");
  assert.equal(lead("Android Z7CodeApp", "#ABCDEFGHJK"), null);
  assert.equal(lead("Android Chrome", "#ABCDEFGHJK"), `intent://connect/${HOST}/ABCDEFGHJK#Intent;scheme=z7-code;package=io.github.zohaib3249.z7code;S.browser_fallback_url=${encodeURIComponent(`${ORIGIN}/#ABCDEFGHJK`)};end`);
  assert.equal(lead("Android Chrome", "#A;component=x;"), null, "nothing made up gets into the link");
  assert.equal(lead("iPhone Safari", "#ABCDEFGHJK"), null);
});

test("a device that is not known any more loses what the app kept there; one that is known does not", async () => {
  const clears = async (status: number) => {
    let cleared = 0;
    const script = /<script>([^]*)<\/script>/.exec(PAIR_PAGE)![1]!;
    const el = Object.assign({ hidden: true }, { focus() {}, addEventListener() {} });
    new Function("document", "location", "navigator", "fetch", "addEventListener", "localStorage", "sessionStorage", script)({ getElementById: () => el }, { hash: "", hostname: HOST, href: ORIGIN, reload() {} }, { userAgent: "iPhone" }, async () => ({ status }), () => {}, { clear: () => cleared++ }, {});
    await new Promise((r) => setTimeout(r, 5));
    return cleared;
  };
  assert.deepEqual([await clears(401), await clears(204)], [1, 0]);
});

test("a no lets nobody in", async () => {
  await on();
  devices.invite();
  const { link, code } = devices.view().invite!;
  const before = devices.view().devices.length;
  const asked = await post("/pair/ask", { end: link.split("#")[1], code });
  devices.answer(devices.view().ask!.id, false);
  const no = await post("/pair/wait", {}, { cookie: cookies(asked) });
  assert.deepEqual([state(no), no.headers["set-cookie"]], ["no", undefined]);
  assert.equal(devices.view().devices.length, before);
});

test("five wrong codes end the code; a stranger without the link can't do that, nor by asking a lot", async () => {
  let now = 0;
  const p = new Pairing(() => {}, () => now);
  p.open();
  let { end, code } = p.view().invite!;
  for (let i = 0; i < 1000; i++) assert.equal(p.try("WRONG", code, "x"), null);
  for (let i = 0; i < 4; i++) assert.equal(p.try(end, "WRONG", "x"), null);
  assert.ok(p.view().invite);
  assert.equal(p.try(end, "WRONG", "x"), null);
  assert.equal(p.view().invite, null);
  assert.match(p.view().spoiled!, /typed wrong 5 times/);
  assert.equal(p.try(end, code, "x"), null);

  p.open();
  ({ end, code } = p.view().invite!);
  now += 5 * 60_000;
  assert.equal(p.try(end, code, "x"), null, "too old");
  assert.match(p.view().spoiled!, /within 5 minutes/);
  p.open();
  assert.equal(p.try(end, code, "x"), null, "a new one ends the one before");
  p.stop();

  await on();
  devices.invite();
  const right = devices.view().invite!;
  const flood = Array.from({ length: 150 }, () => post("/pair/ask", { end: "NOPE", code: "NOPE" }).catch(() => null));
  const started = Date.now();
  assert.equal(state(await post("/pair/ask", { end: right.link.split("#")[1], code: right.code })), "asked");
  assert.ok(Date.now() - started < 3000);
  await Promise.all(flood);
});

test("removed while it is connected, it is out at once and stays out", async () => {
  const cookie = await pair();
  const c = await socket(cookie);
  const { id } = devices.view().devices.find((d) => d.here)!;
  devices.remove(id);
  await c.waitClosed();
  assert.equal((await ask("/api/health", { headers: { cookie } })).status, 401);
  await assert.rejects(socket(cookie));
});

test("after a restart the device is still known; its secret is stored nowhere", async () => {
  const cookie = await pair();
  await devices.stop();
  await assert.rejects(ask("/"), "nothing is left running");
  await s.server.close();
  await fresh();
  await on();
  (await socket(cookie)).close();
  const secret = cookie.split(".")[1]!;
  assert.equal(JSON.stringify(db.prepare("SELECT id, name, hex(hash) AS hash FROM linked_devices").all()).includes(secret), false);
});

test("not used for 60 days = gone; switched off = everything ends at once", async () => {
  const cookie = await pair();
  const c = await socket(cookie);
  await devices.turn(false);
  await c.waitClosed();
  await assert.rejects(ask("/"));
  await on();
  assert.equal((await ask("/api/health", { headers: { cookie } })).status, 200);
  db.prepare("UPDATE linked_devices SET seen_at = ?").run(new Date(Date.now() - 61 * 86_400_000).toISOString());
  assert.equal((await ask("/api/health", { headers: { cookie } })).status, 401);
});

test("leaving the network ends every connection and throws the key away", async () => {
  const c = await socket(await pair());
  const key = join(home.dir, "tailscale/tailscaled.state");
  assert.equal(existsSync(key), true);
  await devices.leave();
  await c.waitClosed();
  await assert.rejects(ask("/"));
  assert.deepEqual([existsSync(key), devices.view().on, devices.view().devices.length > 0], [false, false, true]);
});

test("what is missing is said, and without HTTPS names nobody gets in", async () => {
  const { writeFileSync, rmSync } = await import("node:fs");
  await on();
  writeFileSync(join(home.dir, "state.json"), JSON.stringify({ is: "names-off" }));
  await until(() => devices.view().state === "names-off");
  assert.equal((await ask("/")).status, 404);
  assert.throws(() => devices.invite(), /can't be reached/);
  writeFileSync(join(home.dir, "state.json"), JSON.stringify({ is: "sign-in", url: "javascript:alert(1)" }));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(devices.view().url, null);
  writeFileSync(join(home.dir, "state.json"), JSON.stringify({ is: "sign-in", url: "https://login.tailscale.com/a/123" }));
  await until(() => devices.view().url === "https://login.tailscale.com/a/123");
  rmSync(join(home.dir, "state.json"));
  await until(() => devices.view().state === "ready");
});

test("an agent behind the lock gets to neither the port, the key nor the helper", { skip: process.platform !== "darwin" }, async () => {
  await on();
  // Not in step with this process: the listener is in it.
  const run = (command: string, args: string[]) => promisify(execFile)(...locked(command, args), { timeout: 15_000 }).then((r) => r.stdout, (err: { stderr: string }) => `failed: ${err.stderr}`);
  const direct = ["-sS", "-m", "3", `http://127.0.0.1:${door}/`];
  assert.match(await run("/usr/bin/curl", direct), /Couldn't connect|Could not connect|Failed to connect/);
  assert.equal((await promisify(execFile)("/usr/bin/curl", direct)).stdout, "", "without the lock it answers, with nothing");
  assert.match(await run("/usr/bin/curl", ["-sS", "-m", "3", "-H", `Host: ${HOST}`, `http://127.0.0.1:${outside}/`]), /Type the code/, "from the network: only the page for the code");
  const key = join(home.dir, "tailscale/tailscaled.state");
  assert.equal(readFileSync(key, "utf8"), "the key");
  assert.match(await run("/bin/cat", [key]), /not permitted/);
  assert.match(await run("/bin/ls", [join(home.dir, "tailscale")]), /not permitted/);
  assert.match(await run("/bin/sh", ["-c", `echo x > '${key}'`]), /not permitted/);
  const { copyFileSync, mkdirSync, writeFileSync, chmodSync } = await import("node:fs");
  mkdirSync(join(home.dir, "programs"));
  for (const name of ["tailscale", "z7-remote"]) {
    copyFileSync("/usr/bin/true", join(home.dir, "programs", name));
    chmodSync(join(home.dir, "programs", name), 0o755);
    assert.match(await run("/bin/sh", ["-c", `'${join(home.dir, "programs", name)}' && echo ran`]), /not permitted/, name);
  }
  writeFileSync(join(home.dir, "ok"), "");
});

test("the real helper ends when its input closes, and joins nothing by itself", { skip: !existsSync(join(import.meta.dirname, "../../../remote/bin/z7-remote")) }, async () => {
  const { spawn } = await import("node:child_process");
  const { mkdirSync } = await import("node:fs");
  const dir = join(home.dir, "real");
  mkdirSync(dir);
  // An address where nobody answers, in place of Tailscale's.
  const child = spawn(join(import.meta.dirname, "../../../remote/bin/z7-remote"), [], { env: { HOME: dir, TS_CONTROL_URL: "http://127.0.0.1:1" }, stdio: ["pipe", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  child.stdin.write(`${JSON.stringify({ dir, name: "x", to: "http://127.0.0.1:1", secret: "s" })}\n`);
  await until(() => said.includes("starting"));
  const gone = new Promise((r) => child.once("exit", r));
  child.stdin.end();
  assert.equal(await gone, 0);
});
