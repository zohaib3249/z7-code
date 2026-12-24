import { test } from "node:test";
import assert from "node:assert/strict";
import type { MappedRepo } from "../../../shared/protocol.ts";
import { searchMap, sharedThings } from "./repoMap.ts";

const thing = (id: string, direction: "in" | "out" | "both") => ({ id, kind: "stream", name: id.split(":")[1]!, direction, what: "", config: null, files: [] });
const repo = (name: string, things: MappedRepo["things"], near: MappedRepo["near"]): MappedRepo => ({ name, github: null, summary: `About ${name}`, things, near, agents: [], skills: [], repoId: null, here: null, old: false });
const REPOS = [
  repo("twitter", [thing("kinesis:tweets-{env}", "out"), thing("s3:own", "both")], [{ name: "index", gives: ["kinesis:tweets-{env}"], takes: [], same: [] }]),
  repo("index", [thing("kinesis:tweets-{env}", "in"), thing("api:prices/v1", "in")], [{ name: "twitter", gives: [], takes: ["kinesis:tweets-{env}"], same: [] }, { name: "prices", gives: [], takes: ["api:prices/v1"], same: [] }]),
  repo("prices", [], [{ name: "index", gives: ["api:prices/v1"], takes: [], same: [] }]),
];

test("what is shared: who writes and who reads it, also when the owner does not list it", () => {
  const all = sharedThings(REPOS);
  assert.deepEqual(all.map((s) => [s.name, s.writers, s.readers]), [["prices/v1", ["prices"], ["index"]], ["tweets-{env}", ["twitter"], ["index"]]]);
  assert.deepEqual(searchMap(REPOS, all, "tweets-dev").things.map((t) => t.name), ["tweets-{env}"]);
  assert.deepEqual(searchMap(REPOS, all, "about prices").repos.map((r) => r.name), ["prices"]);
});
