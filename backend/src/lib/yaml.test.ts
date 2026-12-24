import { test } from "node:test";
import assert from "node:assert/strict";
import { readYaml, YamlError } from "./yaml.ts";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

test("reads the ways our repo.yml files are written", () => {
  const text = `# a comment
name: web-shop          # and one behind
read_from: {tag: v1.0, commit: abc}
owners:
  - {name: Ada, source: git-history}
skills: [postgres, kubectl]
connections:
  - id: kinesis:tweets-{env}
    direction: in
    what: Text that goes on
      in the next line.
    evidence:
      - src/a.py:3
  - id: "table:x.{env}.y"
    what: 'it''s: quoted'
unknowns:
- left: |
    one
    two
empty:
`;
  assert.deepEqual(plain(readYaml(text)), {
    name: "web-shop",
    read_from: { tag: "v1.0", commit: "abc" },
    owners: [{ name: "Ada", source: "git-history" }],
    skills: ["postgres", "kubectl"],
    connections: [
      { id: "kinesis:tweets-{env}", direction: "in", what: "Text that goes on in the next line.", evidence: ["src/a.py:3"] },
      { id: "table:x.{env}.y", what: "it's: quoted" },
    ],
    unknowns: [{ left: "one\ntwo" }],
    empty: "",
  });
});

test("says the line instead of guessing", () => {
  const no = (text: string, words: RegExp) => assert.throws(() => readYaml(text), (e) => e instanceof YamlError && words.test(e.message), text);
  no("a: 1\n\tb: 2", /^Line 2: it starts with a tab/);
  no("a: 1\na: 2", /^Line 2: "a" is there twice/);
  no("a: {b: 1", /^Line 1: the "{" is never closed/);
  no('a: "b', /^Line 1: a quote is never closed/);
  no("a: b: c", /^Line 1: text with ": " in it needs quotes/);
  no("a:\n  b: 1\n c: 2", /^Line 3: it is not where it should be/);
  assert.equal(readYaml(""), "");
});
