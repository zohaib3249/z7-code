import { test } from "node:test";
import assert from "node:assert/strict";
import { CLOSE_PROTOCOL_MISMATCH, PROTOCOL_VERSION } from "../../shared/protocol.ts";
import type { ClientMsg, DomainEvent, MethodParams, MethodResult, ServerMsg } from "../../shared/protocol.ts";

test("shared/protocol.ts loads at runtime from the backend and its types line up", () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(CLOSE_PROTOCOL_MISMATCH, 4426);

  // Compile-time checks (pnpm typecheck): these must stay assignable.
  const req: ClientMsg = { t: "req", id: "r1", method: "debug.echo", params: { text: "hi" } satisfies MethodParams<"debug.echo"> };
  const res: ServerMsg = { t: "res", id: "r1", ok: true, result: { text: "hi" } satisfies MethodResult<"debug.echo"> };
  const ev: DomainEvent["type"] = "thread.upserted";
  assert.deepEqual([req.t, res.t, ev], ["req", "res", "thread.upserted"]);
});
