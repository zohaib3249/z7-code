import assert from "node:assert/strict";
import { test } from "node:test";
import type { PreviewOffer } from "../../../shared/work.ts";
import { beside, errorIn, pageAddress, portOf, readFromPage } from "./preview.ts";

test("the page in the preview is a stranger: only what is known and fits is taken", () => {
  const say = (m: object) => readFromPage({ from: "z7-preview", ...m });
  assert.deepEqual(say({ what: "picked", name: "Save button", about: "x".repeat(5000), more: 1 }), { what: "picked", name: "Save button", about: "x".repeat(1800) });
  assert.deepEqual([say({ what: "here", path: "/a?b", first: 1 }), say({ what: "outside", url: "https://a.b" })], [{ what: "here", path: "/a?b", first: false }, { what: "outside", url: "https://a.b" }]);
  assert.deepEqual([say({ what: "console", text: "a" }), say({ what: "silent", text: "http://localhost:8000" }), say({ what: "console", text: " " })], [{ what: "console", text: "a" }, { what: "silent", text: "http://localhost:8000" }, null]);
  assert.deepEqual(say({ what: "escape", more: 1 }), { what: "escape" });
  for (const bad of [null, "x", { what: "here", path: "/a" }]) assert.equal(readFromPage(bad), null);
  for (const bad of [{ what: "here", path: "javascript:1" }, { what: "here", path: 1 }, { what: "outside", url: "javascript:alert(1)" }, { what: "picked", name: " " }, { what: "nope" }]) assert.equal(say(bad), null);
});

test("an address typed by the user stays on this page", () => {
  assert.deepEqual(["", "reports", "/a?b=1", "localhost:3000/reports", "http://127.0.0.1:5/", "http://localhost"].map(pageAddress), ["/", "/reports", "/a?b=1", "/reports", "/", "/"]);
  for (const out of ["https://example.com/a", "//example.com", "javascript:alert(1)", "localhost.evil.com:1/"]) assert.notEqual(pageAddress(out)?.startsWith("http"), true);
  assert.deepEqual(["https://example.com/a", "//example.com", "javascript:alert(1)"].map(pageAddress), [null, null, null]);
});

test("a port or an address, and only of this computer", () => {
  assert.deepEqual(["", " 3000 ", "localhost:8080", "http://127.0.0.1:5/a", "https://[::1]:81"].map(portOf), [null, 3000, 8080, 5, 81].map((port) => ({ port })));
  for (const bad of ["example.com:80", "http://10.0.0.1:80", "localhost.evil.com:1", "localhost", "0", "70000", "abc", "3000 4000", "http://localhost:80@evil.com:81/", "file:///etc"]) assert.ok("problem" in portOf(bad), bad);
});

test("only what is not running yet can be started beside it", () => {
  const offer = (id: string, kind: string, ...programs: [string, string][]) => ({ id, kind, name: id, programs: programs.map(([name, folder]) => ({ name, folder })) }) as unknown as PreviewOffer;
  const offers = [offer("all", "set", ["web", "web"], ["api", "api"]), offer("web dev", "app", ["web", "web"]), offer("web start", "app", ["web start", "web"]), offer("api", "app", ["api", "api"]), offer("worker", "script", ["worker", "api"])];
  assert.deepEqual(beside(offers, [{ name: "web", folder: "web" }]).map((o) => o.id), ["api", "worker"]);
  assert.deepEqual(beside(offers, [{ name: "web", folder: "web" }, { name: "api", folder: "api" }]).map((o) => o.id), ["worker"]);
});

test("the line that says what went wrong", () => {
  assert.equal(errorIn(["$ npm run dev", "node:internal/x:1", "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/a/settings.mjs'", "    at resolve (node:1)", "npm error code 1"]), "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/a/settings.mjs'");
  assert.equal(errorIn(["Traceback (most recent call last):", "ModuleNotFoundError: No module named 'django'"]), "ModuleNotFoundError: No module named 'django'");
  assert.equal(errorIn(["> dev", "sh: vite: command not found"]), "sh: vite: command not found");
  assert.equal(errorIn(["ready"]), null);
});
