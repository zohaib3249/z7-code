import assert from "node:assert/strict";
import test from "node:test";
import { iconName, pictureOf } from "./fileIcons.ts";

const set = {
  file: "file",
  folder: "folder",
  folderExpanded: "folder-open",
  fileExtensions: { ts: "ts", "test.ts": "test", env: "env" },
  fileNames: { "package.json": "node", ".github/labels.yml": "labels" },
  folderNames: { src: "src" },
  folderNamesExpanded: { src: "src-open" },
  languageIds: { python: "py" },
  light: { fileExtensions: { ts: "ts-light" } },
  picture: (name: string) => `pic:${name}`,
};

test("the longest ending, the name and the folder decide", () => {
  const of = (path: string) => iconName(set, { path });
  assert.deepEqual(["a/b.ts", "a/b.test.ts", "A/Package.JSON", ".env", "x/.github/labels.yml", "main.py", "what.xyz", "constructor"].map(of), ["ts", "test", "node", "env", "labels", "py", "file", "file"]);
});

test("folders, open and closed", () => {
  assert.equal(iconName(set, { path: "a/src", folder: true }), "src");
  assert.equal(iconName(set, { path: "a/src", folder: true, open: true }), "src-open");
  assert.equal(iconName(set, { path: "a/other", folder: true, open: true }), "folder-open");
});

test("a light page has pictures of its own where the set has some", () => {
  assert.equal(pictureOf(set, { path: "a.ts" }, true), "pic:ts");
  assert.equal(pictureOf(set, { path: "a.ts" }, false), "pic:ts-light");
  assert.equal(pictureOf(set, { path: "package.json" }, false), "pic:node");
});
