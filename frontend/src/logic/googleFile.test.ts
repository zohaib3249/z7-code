import assert from "node:assert/strict";
import { test } from "node:test";
import { readGoogleFile } from "./googleFile.ts";

test("the file from Google is read; others are told apart", () => {
  const keys = { client_id: "1-a.apps.googleusercontent.com", client_secret: "made-up-secret" };
  assert.deepEqual(readGoogleFile(JSON.stringify({ installed: { ...keys, project_id: "x" } })), { clientId: keys.client_id, secret: keys.client_secret });
  assert.equal(readGoogleFile(JSON.stringify({ web: keys })), "web");
  for (const other of ["", "x", "null", "{}", '{"installed":{}}', '{"type":"service_account"}']) assert.equal(readGoogleFile(other), null);
});
