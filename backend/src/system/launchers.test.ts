import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { moveLauncher, movedLauncher } from "./launchers.ts";

/** A real zip with one stored file, its offsets counted from its own start, as pip and uv write it. */
function zipOf(name: string, text: string): Buffer {
  const [file, data] = [Buffer.from(name), Buffer.from(text)];
  const local = Buffer.alloc(30);
  local.write("PK\x03\x04", "latin1");
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.write("PK\x01\x02", "latin1");
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + file.length, 12);
  end.writeUInt32LE(local.length + file.length + data.length, 16);
  return Buffer.concat([local, file, data, central, file, end]);
}

const OLD = "C:\\Users\\ann\\shop\\.venv";
const NEW = "C:\\Users\\ann\\copies\\shop b\\.venv";
const swap = (t: string) => t.replaceAll(OLD, NEW);
const main = zipOf("__main__.py", `#!${OLD}\\Scripts\\python.exe\nimport sys\n`);

test("pip's launcher: only the line before the zip changes, and it may get longer", () => {
  const exe = Buffer.concat([Buffer.from("MZ launcher\x00\x00#!not this\x00", "latin1"), Buffer.from(`#!${OLD}\\Scripts\\python.exe\n`), main]);
  const moved = movedLauncher(exe, swap);
  assert.ok(moved !== null && "bytes" in moved);
  assert.ok(moved.bytes.includes(Buffer.from(`#!${NEW}\\Scripts\\python.exe\nPK\x03\x04`)));
  assert.deepEqual(moved.bytes.subarray(-main.length), main);
  assert.deepEqual(moved.bytes.subarray(0, 24), exe.subarray(0, 24));
  assert.equal(movedLauncher(exe, (t) => t), null);
  assert.equal(movedLauncher(Buffer.from("MZ just a program", "latin1"), swap), null);
});

test("uv's older launcher: the path at its end gets its new length", () => {
  const path = Buffer.from(`${OLD}\\Scripts\\python.exe`);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(path.length);
  const exe = Buffer.concat([Buffer.from("MZ trampoline", "latin1"), main, path, size, Buffer.from("UVSC")]);
  const moved = movedLauncher(exe, swap);
  assert.ok(moved !== null && "bytes" in moved);
  const fresh = Buffer.from(`${NEW}\\Scripts\\python.exe`);
  assert.equal(moved.bytes.readUInt32LE(moved.bytes.length - 8), fresh.length);
  assert.equal(moved.bytes.subarray(-8 - fresh.length, -8).toString(), fresh.toString());
  assert.equal(moved.bytes.subarray(-4).toString(), "UVSC");
});

test("uv's launcher of today keeps its path inside: the copy's Python runs its zip through a .cmd and a script", () => {
  // As uv 0.14 writes it: the path in a resource, right before the zip, then padding.
  const exe = Buffer.concat([Buffer.from("MZ trampoline\x00\x00", "latin1"), Buffer.from(`${OLD}\\Scripts\\python.exe`), main, Buffer.alloc(300)]);
  assert.deepEqual(movedLauncher(exe, swap), { zip: true });
  assert.equal(movedLauncher(exe, (t) => t), null);
  const dir = mkdtempSync(join(tmpdir(), "z7-launch-"));
  try {
    writeFileSync(join(dir, "pytest.exe"), exe);
    assert.equal(moveLauncher(join(dir, "pytest.exe"), exe, swap), true);
    assert.deepEqual(readFileSync(join(dir, "pytest.pyz")), exe);
    assert.equal(readFileSync(join(dir, "pytest.cmd"), "utf8"), '@"%~dp0python.exe" "%~dp0pytest.pyz" %*\r\n');
    assert.match(readFileSync(join(dir, "pytest"), "utf8"), /exec "\$here\/python\.exe" "\$here\/pytest\.pyz" "\$@"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
