import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { IncomingMessage } from "node:http";
import { Hono } from "hono";
import { markDevice } from "./link/fromDevice.ts";
import { registerPage } from "./page.ts";

let top: string;
const app = new Hono();
before(() => {
  top = mkdtempSync(join(tmpdir(), "page-"));
  mkdirSync(join(top, "dist/assets"), { recursive: true });
  writeFileSync(join(top, "dist/index.html"), "the page");
  writeFileSync(join(top, "dist/assets/a.js"), "a script");
  writeFileSync(join(top, "secret.json"), "secret");
  registerPage(app, join(top, "dist"), () => 4310);
});
after(() => rmSync(top, { recursive: true, force: true }));

const get = (path: string, headers = {}) => app.request(`http://127.0.0.1:4310${path}`, { headers: { host: "127.0.0.1:4310", ...headers } });

test("every address of the page gives the page, and it can't be put in a frame", async () => {
  for (const path of ["/", "/chat/123", "/inbox?x=1", "/%zz"]) {
    const r = await get(path);
    assert.equal(await r.text(), "the page", path);
    assert.equal(r.headers.get("content-security-policy"), "frame-ancestors 'none'");
  }
});

test("a file is given with its type, a missing one is said to be missing", async () => {
  const r = await get("/assets/a.js");
  assert.equal(await r.text(), "a script");
  assert.match(r.headers.get("content-type")!, /javascript/);
  assert.equal((await get("/assets/old.js")).status, 404);
  assert.equal((await get("/api/nothing")).status, 404);
});

test("nothing outside of its folder, and nothing for another site", async () => {
  assert.doesNotMatch(await (await get("/..%2fsecret.json")).text(), /secret/);
  assert.doesNotMatch(await (await get("/%2e%2e/secret.json")).text(), /secret/);
  assert.equal((await get("/", { host: "evil.test" })).status, 403);
  assert.equal((await get("/", { origin: "http://evil.test" })).status, 403);
});

test("a phone gets the scripts packed, this computer as they are", async () => {
  const incoming = {} as IncomingMessage;
  markDevice(incoming, "phone");
  const ask = (headers: Record<string, string>, env?: object) => app.request("http://127.0.0.1:4310/assets/a.js", { headers: { host: "127.0.0.1:4310", ...headers } }, env);
  for (let i = 0; i < 2; i++) {
    const r = await ask({ "accept-encoding": "gzip, br" }, { incoming });
    assert.equal(r.headers.get("content-encoding"), "gzip");
    assert.equal(gunzipSync(Buffer.from(await r.arrayBuffer())).toString(), "a script");
  }
  for (const r of [await ask({ "accept-encoding": "gzip" }), await ask({}, { incoming })]) {
    assert.equal(r.headers.get("content-encoding"), null);
    assert.equal(await r.text(), "a script");
  }
});
