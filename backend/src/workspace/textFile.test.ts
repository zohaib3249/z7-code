import { test } from "node:test";
import assert from "node:assert/strict";
import { plainLines, readText, withLineEnds, writeText } from "./textFile.ts";

test("every encoding comes back byte for byte", () => {
  const all = Uint8Array.from({ length: 255 }, (_, i) => i + 1);
  const wide = Buffer.from("añ😀\r\nb", "utf16le");
  for (const [bytes, encoding] of [
    [Buffer.from("añ😀"), "utf-8"],
    [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("añ")]), "utf-8-bom"],
    [Buffer.concat([Buffer.from([0xff, 0xfe]), wide]), "utf-16le"],
    [Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(wide).swap16()]), "utf-16be"],
    [Buffer.from(all), "windows-1252"],
    [Buffer.alloc(0), "utf-8"],
  ] as const) {
    const read = readText(bytes)!;
    assert.equal(read.encoding, encoding);
    assert.deepEqual(writeText(read.text, encoding), bytes, encoding);
  }
  assert.deepEqual(writeText("a→", "windows-1252"), { letter: "→" });
});

test("what is no text: zeros, half a letter of a wide encoding; a long one cut in a letter still is", () => {
  assert.equal(readText(Buffer.from("a\0b")), null);
  assert.equal(readText(Buffer.from([0xff, 0xfe, 0x61])), null);
  assert.equal(readText(Buffer.from([0x61, 0xc3]), true)?.text, "a");
  assert.equal(readText(Buffer.from([0x61, 0xc3]))?.encoding, "windows-1252");
});

test("line ends stay as they were, also when a file has several kinds", () => {
  const same = (before: string) => assert.equal(withLineEnds(plainLines(before), before), before, JSON.stringify(before));
  for (const f of ["", "a", "a\n", "a\r\nb\r\n", "a\rb\r", "a\r\nb\nc\rd", "\r\n\n\r\r\n", "x\n\r\ny", "\n"]) same(f);
  assert.equal(withLineEnds("a\nnew\nb\n", "a\r\nb\r\n"), "a\r\nnew\r\nb\r\n");
  // Two changes with an untouched line of the rarer kind between them.
  assert.equal(withLineEnds("A\nb\nC\nd\ne", "a\r\nb\nc\r\nd\r\ne"), "A\r\nb\nC\r\nd\r\ne");
  assert.equal(withLineEnds("b\nc\n", "a\r\nb\nc\r\n"), "b\nc\r\n");
  assert.equal(withLineEnds("a\nb", "a"), "a\nb");
});
