import { test } from "node:test";
import assert from "node:assert/strict";
import { readLook, readNames } from "./wsl.ts";

test("the Linux to work in is found, not the one of Docker, also as older Windows writes it", () => {
  assert.deepEqual(readNames("docker-desktop\r\nUbuntu-24.04\r\nDebian\r\n"), ["Ubuntu-24.04", "Debian"]);
  assert.deepEqual(readNames([..."Ubuntu\r\n"].map((c) => `${c}\0`).join("")), ["Ubuntu"]);
  assert.deepEqual(readNames("Windows Subsystem for Linux has no installed distributions.\r\n"), []);
});

test("what Linux says of itself is read between other words, and only when it is whole", () => {
  const said = "Welcome\nz7-home=/home/sam\nz7-uid=1000\nz7-kernel=6.6.87.2-microsoft-standard-WSL2\nz7-missing= bwrap lsof\nz7-apt=yes\nz7-unpacked=0.3.0-abc \nz7-end=\n";
  assert.deepEqual(readLook(said), { home: "/home/sam", uid: 1000, kernel: "6.6.87.2-microsoft-standard-WSL2", missing: ["bwrap", "lsof"], apt: true, gh: false, unpacked: ["0.3.0-abc"] });
  assert.equal(readLook(said.replace("z7-end=", "")), null);
  assert.equal(readLook("sh: not found"), null);
});
