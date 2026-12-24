import { test } from "node:test";
import assert from "node:assert/strict";
import type { RepoAge } from "../../../shared/protocol.ts";
import { ageLong, ageShort, waitingText } from "./repoAge.ts";

const now = new Date("2026-12-23T10:00:00");
const age = (more: Partial<RepoAge>): RepoAge => ({ name: "web-shop", line: "main", from: "2026-12-10", commits: 14, touching: 2, files: [], unknown: null, ...more });

test("how old the pages are, in words; nothing when they are current or it is not known", () => {
  assert.equal(ageShort(age({})), "14 commits since its pages, 2 touch files they name");
  assert.equal(ageShort(age({ commits: 1, touching: 1 })), "1 commit since its pages, 1 touches files they name");
  assert.deepEqual([ageShort(age({ commits: 0 })), ageShort(age({ unknown: "x" })), ageShort(undefined)], [null, null, null]);
  assert.equal(ageLong(age({ files: [{ path: "a", gone: true, proves: [] }] }), now), "Its pages are from 10 December. Since then 14 commits came to main. 2 of them touch files the pages name for a connection. One of these files is gone.");
  assert.equal(ageLong(age({ touching: 0 }), now), "Its pages are from 10 December. Since then 14 commits came to main, none in a file the pages name for a connection.");
});

test("which notes wait, by repo and branch", () => {
  assert.equal(waitingText([]), null);
  assert.equal(waitingText([{ repo: "a", branch: "x", count: 1 }]), "1 note from work on branches is not in the pages yet: a (x).");
  assert.equal(waitingText([{ repo: "a", branch: "x", count: 2 }, { repo: "a", branch: "y", count: 1 }, { repo: "b", branch: "z", count: 1 }]), "4 notes from work on branches are not in the pages yet: a (x, y), b (z).");
});
