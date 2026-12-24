import { test } from "node:test";
import assert from "node:assert/strict";
import { programText, shownPrograms, volumeName } from "./programs.ts";

const row = (name: string, kind: "app" | "background", ports: number[] = []) => ({ id: name, name, kind, memory: 1_200_000_000, cpu: 3.4, ports, since: "2026-12-24T09:00:00Z", locked: null, service: false });

test("what is shown: by kind, and a search looks at everything", () => {
  const rows = [row("Slack", "app"), row("redis", "background", [6379])];
  assert.deepEqual(shownPrograms(rows, "app", "").map((r) => r.name), ["Slack"]);
  assert.deepEqual(shownPrograms(rows, "app", "637").map((r) => r.name), ["redis"]);
  assert.equal(shownPrograms(rows, "all", " ").length, 2);
});

test("words", () => {
  assert.equal(programText(row("a", "app", [80, 443])), "1.2 GB of memory, 3% of the processor, ports 80, 443");
  assert.equal(programText({ ...row("a", "app", [1, 2, 3, 4, 5, 6]), cpu: 0.2 }), "1.2 GB of memory, ports 1, 2, 3, 4 and 2 more");
  assert.deepEqual([0, 40, 63, 100].map(volumeName), ["10", "50", "75", "100"]);
});
