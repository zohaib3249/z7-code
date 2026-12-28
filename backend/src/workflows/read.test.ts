import { test } from "node:test";
import assert from "node:assert/strict";
import { aboutFile, combinations, comboText, parse } from "./read.ts";

const CI = `name: CI
on:
  push: { branches: [main] }
  workflow_dispatch:
    inputs:
      where: { description: Where to, type: choice, options: [qa, prod], required: true }
      dry: { type: boolean, default: true }
jobs:
  test:
    runs-on: ubuntu-latest
    strategy: { matrix: { node: [20, "22.10"] } }
    steps:
      - run: echo \${{ secrets.NPM_TOKEN }} \${{ secrets.GITHUB_TOKEN }}
  win: { runs-on: windows-latest, needs: test, steps: [{ run: dir }] }
  db:
    name: With a database
    runs-on: ubuntu-latest
    services: { postgres: { image: "postgres:16" } }
    steps: [{ run: psql }]
`;

test("what a file is about: how it starts, what it asks, what can't run here, which keys it wants", () => {
  const a = aboutFile("ci.yml", CI);
  assert.deepEqual([a.name, a.events, a.keys, a.problem], ["CI", ["push", "workflow_dispatch"], ["NPM_TOKEN"], null]);
  assert.deepEqual(a.inputs.map((i) => [i.name, i.kind, i.usual, i.needed]), [["where", "pick", "qa", true], ["dry", "yes_no", "true", false]]);
  assert.deepEqual(a.jobs.map((j) => [j.id, j.name, j.needs, j.notHere]), [["test", "test", [], null], ["win", "win", ["test"], "It is made for Windows."], ["db", "With a database", [], "It wants postgres in a container beside it."]]);
});

test("numbers and yes and no only without quotes", () => {
  const steps = (parse(`on: push\njobs:\n  a:\n    v: ["3.10", 3.10, true, 'true', null, 1.0.0]\n`).jobs as { a: { v: unknown } }).a.v;
  assert.deepEqual(steps, ["3.10", 3.1, true, "true", null, "1.0.0"]);
});

test("a file that can't be followed says why", () => {
  assert.match(aboutFile("x.yml", "on: push\n").problem!, /no jobs/);
  assert.match(aboutFile("x.yml", "on: push\njobs:\n  a: *one\n").problem!, /Line 3.*one/);
  assert.match(aboutFile("x.yml", "\tjobs:").problem!, /tab/);
});

test("a part with a name can be used again", () => {
  const { jobs } = parse("on: push\njobs:\n  a: &one\n    runs-on: x\n    steps: &all\n    - run: a\n  b: *one\n  c:\n    steps: *all\n") as { jobs: Record<string, unknown> };
  assert.equal(jobs.b, jobs.a);
  assert.equal(JSON.stringify(jobs.c), '{"steps":[{"run":"a"}]}');
});

test("matrix: all combinations, include adds to those that fit or makes a new one, exclude takes out", () => {
  const all = combinations({ os: ["a", "b"], n: [1, 2], exclude: [{ os: "b", n: 1 }], include: [{ os: "a", extra: "x" }, { os: "c" }] });
  assert.deepEqual(all.map(comboText), ["a, 1, x", "a, 2, x", "b, 2", "c"]);
  assert.deepEqual(combinations(null), [{}]);
  assert.deepEqual(combinations({ include: [{ leg: "uv" }, { leg: "pip" }] }).map(comboText), ["uv", "pip"]);
});
