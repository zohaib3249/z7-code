import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { CLOSE_PROTOCOL_MISMATCH, PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { startTestServer, TestClient, upgradeStatus } from "../test/wsHarness.ts";
import { isHostAllowed, isOriginAllowed, allowedOrigins } from "./origin.ts";

let t: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  t = await startTestServer();
});
after(async () => {
  await t.server.close();
});

test("right protocol version → hello with protocol, bootId, serverTime; socket stays open", async () => {
  const c = new TestClient(t.url());
  const hello = await c.waitFor((m) => m.t === "hello");
  assert.deepEqual(Object.keys(hello).sort(), ["bootId", "protocol", "serverTime", "system", "t", "twelve"]);
  // The page learns which computer the app runs on, also on a phone, so its words and install lines fit it.
  assert.deepEqual(hello.t === "hello" && Object.keys(hello.system ?? {}).sort(), ["fileManager", "id", "name"]);
  assert.equal(hello.t === "hello" && hello.protocol, PROTOCOL_VERSION);
  assert.equal(hello.t === "hello" && hello.bootId, t.server.bootId);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(c.closed, null);
  c.close();
});

test("wrong or missing protocol version → hello, then close 4426 with a plain reason", async () => {
  for (const q of ["v=0", ""]) {
    const c = new TestClient(t.url(q));
    await c.waitFor((m) => m.t === "hello");
    const closed = await c.waitClosed();
    assert.equal(closed.code, CLOSE_PROTOCOL_MISMATCH);
    assert.match(closed.reason, /Reload/);
  }
});

test("foreign Origin → 403 before upgrade; our origins and no Origin → 101", async () => {
  const port = t.server.port;
  assert.equal(await upgradeStatus(port, { Origin: "https://evil.test" }), 403);
  assert.equal(await upgradeStatus(port, { Origin: "http://127.0.0.1:9999" }), 403);
  assert.equal(await upgradeStatus(port, {}), 101);
  assert.equal(await upgradeStatus(port, { Origin: "http://localhost:5310" }), 101);
  assert.equal(await upgradeStatus(port, { Origin: "http://127.0.0.1:5310" }), 101);
  assert.equal(await upgradeStatus(port, { Origin: `http://127.0.0.1:${port}` }), 101);
  assert.equal(await upgradeStatus(port, { Origin: `http://localhost:${port}` }), 101);
});

test("non-loopback Host (DNS rebinding) → 403", async () => {
  assert.equal(await upgradeStatus(t.server.port, { Host: `evil.test:${t.server.port}` }), 403);
});

test("the Host refusal tells the user where to open the app", async () => {
  const { request } = await import("node:http");
  const body = await new Promise<string>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: t.server.port, path: "/api/health", headers: { Host: "evil.test" } }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve(b));
    });
    req.on("error", reject);
    req.end();
  });
  assert.match(body, new RegExp(`Open the app at http://127\\.0\\.0\\.1:${t.server.port}\\.$`));
});

test("the same guard covers /api routes", async () => {
  const base = `http://127.0.0.1:${t.server.port}/api/health`;
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(base, { headers: { Origin: "https://evil.test" } })).status, 403);
});

test("origin and host rules", () => {
  const allowed = allowedOrigins(4310);
  assert.equal(isOriginAllowed(undefined, allowed), true);
  assert.equal(isOriginAllowed("http://localhost:4310", allowed), true);
  assert.equal(isOriginAllowed("http://localhost:4311", allowed), false);
  assert.equal(isOriginAllowed("null", allowed), false);
  assert.equal(isHostAllowed("127.0.0.1:4310"), true);
  assert.equal(isHostAllowed("localhost"), true);
  assert.equal(isHostAllowed("127.0.0.1.evil.test:4310"), false);
  assert.equal(isHostAllowed(undefined), false);
});
