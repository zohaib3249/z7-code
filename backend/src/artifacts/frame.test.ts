import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { COLOURS, LOOK, PLAIN, THEME } from "./colours.ts";
import { startFrameServer } from "./frame.ts";

// What a browser makes of these rules is proven in a browser: see src/artifacts/frame/closed.html.
test("the server of the closed frame sends pages that may load nothing and go nowhere, and has nothing else", async (t) => {
  const frame = await startFrameServer();
  t.after(() => frame.close());
  const get = (path: string, { host = `localhost:${frame.port}`, method = "GET" } = {}) =>
    new Promise<{ status: number; rules: string; type: string; body: string }>((ok, no) => {
      request({ port: frame.port, host: "127.0.0.1", path, method, headers: { host } }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (c) => (body += c)).on("end", () => ok({ status: res.statusCode!, rules: String(res.headers["content-security-policy"]), type: String(res.headers["content-type"]), body }));
      })
        .on("error", no)
        .end();
    });
  const at = `http://localhost:${frame.port}`;
  const shell = await get("/shell");
  assert.match(shell.rules, new RegExp(`frame-src ${at}/page;`));
  assert.match(shell.body, /sandbox="allow-scripts allow-forms" src="\/page"/);
  const page = await get("/page?secret=1");
  for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'", "webrtc 'block'", "sandbox allow-scripts allow-forms"]) assert.ok(page.rules.includes(rule), rule);
  assert.ok(!page.rules.includes("allow-same-origin") && !page.rules.includes("allow-popups") && !page.rules.includes("allow-top-navigation"));
  assert.ok(!page.body.includes("secret"));
  // One script, on one line, that nothing in it can end.
  assert.equal(page.body.match(/<\/script/g)!.length, 1);
  assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(page.body)![1]!));
  assert.match((await get("/lib/chart.js")).body.slice(0, 200), /Chart\.js/);
  assert.ok((await get("/lib/mermaid.js")).body.length > 1_000_000);
  assert.deepEqual([(await get("/api/health")).status, (await get("/")).status, (await get("/lib/../package.json")).status], [404, 404, 404]);
  assert.equal((await get("/shell", { host: "evil.test" })).status, 403, "another name for this computer");
  assert.equal((await get("/shell", { host: "x.localhost.evil.test" })).status, 403);
  const own = await get("/shell", { host: `x1-2.localhost:${frame.port}` });
  assert.ok(own.rules.includes(`frame-src http://x1-2.localhost:${frame.port}/page;`));
  assert.match((await get("/page", { host: `x1-2.localhost:${frame.port}` })).rules, new RegExp(`frame-ancestors http://x1-2.localhost:${frame.port} `));
  assert.equal((await get("/shell", { method: "POST" })).status, 403);
});

test("every page begins with the app's colours and a script that is whole on one line", () => {
  for (const name of ["page", "ink", "line", "edge", "main", "hover", "accent", "second", "series-1", "series-8"]) assert.match(COLOURS, new RegExp(`--${name}: ?light-dark\\(#`), name);
  assert.ok(COLOURS.includes("--on-main:#ffffff"));
  assert.doesNotMatch(COLOURS + THEME, /oklch|NaN|undefined|--tint|--main-h/);
  // A colour that is used and not there would be black on dark.
  for (const [, name] of PLAIN.matchAll(/var\(--([\w-]+)/g)) assert.ok(name === "at" || COLOURS.includes(`--${name}:`), name);
  assert.ok(!LOOK.includes("\n"));
  assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(LOOK)![1]!));
});
