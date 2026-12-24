import { test } from "node:test";
import assert from "node:assert/strict";
import { bundlesOf, litBy, type Shared, shortAbout, tieId, tiesOf } from "./repoMap.ts";
import { layout, type Picture, settle } from "./repoMapLayout.ts";

const table = (name: string, writers: string[], readers: string[], kind = "table"): Shared => ({ id: `${kind}:${name}`, kind, name, writers, readers });
const draw = (repos: string[], things: Shared[], shape?: number) => {
  const bundles = bundlesOf(things);
  return layout(repos, bundles, tiesOf(bundles), shape);
};
const overlaps = ({ spots }: Picture) => spots.flatMap((a, i) => spots.slice(i + 1).filter((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).map((b) => `${a.id} on ${b.id}`));

/** As many as the team has, mixed the same way each time. */
function big() {
  const repos = Array.from({ length: 23 }, (_, i) => `repo-${i}`);
  const some = (seed: number, n: number) => Array.from({ length: n }, (_, i) => repos[(seed * 7 + i * i * 5 + i) % 20]!);
  return { repos, things: Array.from({ length: 150 }, (_, i) => table(`db.set${i % 30}.t${i}`, [...new Set(some(i % 30, 1 + (i % 3)))], [...new Set(some(i + 3, 1 + (i % 6)))])) };
}

test("23 repos: nothing lies on something else, everything is in the picture, the same each time, and soon", () => {
  const { repos, things } = big();
  const began = performance.now();
  const picture = draw(repos, things, 1.1);
  assert.ok(performance.now() - began < 1500);
  assert.deepEqual(overlaps(picture), []);
  assert.ok(picture.spots.every((s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= picture.width && s.y + s.h <= picture.height));
  assert.deepEqual(picture.spots.filter((s) => s.is === "repo").map((s) => s.id).concat(picture.alone).sort(), [...repos].sort());
  assert.deepEqual(draw([...repos].reverse(), [...things].reverse(), 1.1), picture);
});

test("who sends stands left, who reads right; a circle and repos without a connection are fine", () => {
  const side = (p: Picture, id: string) => p.spots.find((s) => s.id === id)?.side;
  const line = draw(["index", "twitter", "alone"], [table("db.x.tweets", ["twitter"], ["index"])]);
  assert.deepEqual([side(line, "twitter"), side(line, "index"), line.alone], ["left", "right", ["alone"]]);
  const circle = draw(["a", "b", "c"], [table("db.x.one", ["a"], ["b"]), table("db.y.two", ["b"], ["c"]), table("db.z.three", ["c"], ["a"])]);
  assert.deepEqual(overlaps(circle), []);
  assert.equal(circle.spots.length, 6);
  assert.deepEqual(draw([], []).spots, []);
});

test("boxes stand where they want to, as long as there is room", () => {
  assert.deepEqual(settle([0, 100], 20, 200), [0, 100]);
  assert.deepEqual(settle([50, 50, 50], 20, 200), [30, 50, 70]);
  assert.deepEqual(settle([190, 190], 20, 200), [180, 200]);
});

test("tables that belong together are one, those with other writers are not", () => {
  const all = [table("demo-{env}.reddit.comments", ["reddit"], ["index"]), table("gold-{env}.reddit.daily", ["reddit"], ["report"]), table("d.meta.asset", ["assets"], ["index"]), table("d.meta.community_reddit", ["reddit"], ["index"]), table("d.meta.community_on_asset", ["twitter"], ["index"]), table("prices-{env}", ["assets"], ["index"], "stream")];
  const bundles = bundlesOf(all);
  assert.deepEqual(bundles.map((b) => [b.name, b.things.length]).sort(), [["meta.asset", 1], ["meta.community", 2], ["prices", 1], ["reddit", 2]]);
  // Only what really goes from one to the other: the report reads another reddit table than the index.
  const reddit = bundles.find((b) => b.name === "reddit")!;
  const lit = litBy({ repo: "report" }, bundles);
  assert.deepEqual([...lit.repos].sort(), ["reddit", "report"]);
  assert.equal(lit.bundles.get(reddit.id)?.size, 1);
  assert.deepEqual([lit.ties.get(tieId("reddit", reddit.id)), lit.ties.get(tieId("report", reddit.id))], ["writes", "reads"]);
});

test("reading back what it wrote does not make a repo a reader, unless nobody else reads it", () => {
  const way = (things: Shared[]) => tiesOf(bundlesOf(things)).find((t) => t.repo === "a")!.way;
  assert.equal(way([table("d.x.t", ["a"], ["a", "b"])]), "writes");
  assert.equal(way([table("d.x.t", ["a", "b"], ["a", "b"])]), "both");
});

test("what a repo does, short", () => {
  assert.equal(shortAbout("Daily Databricks job that scores how much people talk. Second."), "Scores how much people talk");
  assert.equal(shortAbout("The points engine. Reads events."), "The points engine. Reads events");
});
