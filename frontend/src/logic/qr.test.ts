import assert from "node:assert/strict";
import { test } from "node:test";
import { APK } from "./devices.ts";
import { correction, qrCode } from "./qr.ts";

test("the correction is that of the example in the standard", () => {
  // Version 1-M, "01234567", ISO/IEC 18004, annex I.
  assert.deepEqual(correction([0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11], 10), [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
});

test("it grows with the text, and a text that is too long gives none", () => {
  assert.equal(qrCode("https://a.ts.net")!.length, 21);
  assert.equal(qrCode("https://z7-code.tail1a2b3c.ts.net/#abcdefghjk")!.length, 29);
  assert.equal(qrCode(APK)!.length, 33);
  assert.equal(qrCode("x".repeat(106))!.length, 37);
  assert.equal(qrCode("x".repeat(107)), null);
});
