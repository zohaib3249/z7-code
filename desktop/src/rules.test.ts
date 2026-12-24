import { test } from "node:test";
import assert from "node:assert/strict";
import { isOurs, mayAsk, opensOutside } from "./rules.ts";

test("only our own address is shown in the window", () => {
  assert.equal(isOurs("http://127.0.0.1:4310/chat/1", 4310), true);
  for (const url of ["http://127.0.0.1:4311/", "http://127.0.0.1:4310@evil.test/", "http://127.0.0.1.evil.test:4310/", "https://127.0.0.1:4310/", "http://localhost:4310/", "file:///etc/passwd", "about:blank", "javascript:1", ""]) assert.equal(isOurs(url, 4310), false, url);
  assert.equal(isOurs("http://127.0.0.1/", 0), false, "before the backend is there");
});

test("only pages and mail are handed on", () => {
  for (const url of ["https://github.com/a", "http://127.0.0.1:3000/", "mailto:a@b.c"]) assert.equal(opensOutside(url), true, url);
  for (const url of ["file:///Applications/x.app", "javascript:1", "vscode://x", "ssh://x", "smb://x/y", "", "x"]) assert.equal(opensOutside(url), false, url);
});

test("a page gets notices and the clipboard, not the camera", () => {
  assert.deepEqual(["notifications", "clipboard-read", "media", "geolocation", "openExternal", "hid"].map(mayAsk), [true, true, false, false, false, false]);
});
