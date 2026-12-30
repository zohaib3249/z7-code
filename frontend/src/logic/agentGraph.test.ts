import { test } from "node:test";
import assert from "node:assert/strict";
import type { AskLine, HelperLine, PartLine } from "../../../shared/protocol.ts";
import { type AgentNode, count, layoutTree, nextTo, together, type TreePicture, treesOf } from "./agentGraph.ts";

const at = (s: number) => new Date(Date.UTC(2026, 11, 23, 10) + s * 1000).toISOString();
const ask = (id: string, from = 0): AskLine => ({ id, source: "user", text: "Do it", model: "opus", state: "working", startedAt: at(from), endedAt: null });
/** `to` = null: it still works. */
const agent = (id: string, from: number, to: number | null, parentId: string | null = null, askId = "m"): HelperLine => ({ id, parentId, askId, name: "coder", title: id, task: "", model: null, woken: false, before: null, asked: [], told: [], state: to === null ? "working" : "done", startedAt: at(from), endedAt: to === null ? null : at(to), tokens: null, dollars: null, files: [] });
const draw = (helpers: HelperLine[], room = 520, parts: PartLine[] = []) => layoutTree(treesOf({ asks: [ask("m")], helpers, parts })[0]!, room);
const overlaps = ({ spots }: TreePicture) => spots.flatMap((a, i) => spots.slice(i + 1).filter((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).map((b) => `${a.node.id} on ${b.node.id}`));
const spot = (p: TreePicture, id: string) => p.spots.find((s) => s.node.id === id)!;
const inside = (p: TreePicture) => p.spots.every((s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= p.width && s.y + s.h <= p.height);

test("started together stand side by side, later ones below, each under the one that started it", () => {
  const p = draw([agent("a", 0, 30), agent("b", 8, 90), agent("c", 100, null), agent("a1", 5, 20, "a"), agent("a2", 6, 20, "a1")]);
  assert.deepEqual(overlaps(p), []);
  assert.equal(spot(p, "a").y, spot(p, "b").y);
  assert.ok(spot(p, "c").y > spot(p, "a2").y && spot(p, "a2").y > spot(p, "a1").y && spot(p, "a1").y > spot(p, "a").y);
  assert.ok(spot(p, "a1").x > spot(p, "a").x && spot(p, "a2").x > spot(p, "a1").x);
  assert.deepEqual(p.times.map((t) => [t.id, t.then, t.at]), [["c", true, Date.parse(at(100))]], "a time only where it says something new");
  for (const w of p.wires) {
    const to = spot(p, w.id);
    assert.ok(w.x2 >= to.x && w.x2 <= to.x + to.w && w.y2 === to.y, "a line ends at the top of its node");
    assert.ok(p.spots.every((s) => !(w.x2 > s.x && w.x2 < s.x + s.w && w.turn > s.y && w.turn < s.y + s.h)), "and turns beside no node");
  }
  assert.deepEqual(p.wires.filter((w) => w.works).map((w) => w.id), ["m main", "c"]);
});

test("one that was resumed is there once in each message, where it began, and moves nothing", () => {
  const again = (id: string, before: string, from: number, to: number | null, askId = "m"): HelperLine => ({ ...agent(id, from, to, null, askId), woken: true, before });
  const all = [agent("a", 0, 30), agent("b", 40, 45), agent("kid", 5, 9, "a"), again("a2", "a", 50, 60), agent("new", 210, null, null, "n"), again("a3", "a2", 205, 220, "n"), { ...again("no", "a3", 230, 231, "n"), state: "failed" as const, refused: true as const }, again("a4", "a3", 300, null, "n")];
  const [first, second] = treesOf({ asks: [ask("m"), ask("n", 200)], helpers: all, parts: [] });
  const shape = (n: AgentNode): unknown => [n.id, ...n.kids.map(shape)];
  assert.deepEqual(shape(first!), ["m", ["m main", ["a", ["kid"]], ["b"]]]);
  assert.deepEqual(shape(second!), ["n", ["n main", ["a3"], ["new"]]]);
  assert.deepEqual([count(first!), count(second!)], [3, 2]);
  const [node] = second!.kids[0]!.kids;
  assert.deepEqual(node!.is === "agent" && [node!.helper.id, node!.works, node!.helper.state], ["a4", true, "working"], "it opens and stands as its newest time");
  const [before, after] = [draw(all.slice(0, 3)), draw(all.slice(0, 4).map((h) => (h.id === "a2" ? { ...h, state: "working" as const, endedAt: null } : h)))];
  for (const s of before.spots) assert.deepEqual([spot(after, s.node.id).x, spot(after, s.node.id).y], [s.x, s.y]);
  assert.equal(after.spots.length, before.spots.length);
});

test("a new agent or an end moves none of those before", () => {
  const before = draw([agent("a", 0, null), agent("b", 5, null)]);
  const after = draw([agent("a", 0, 40), agent("b", 5, 41), agent("c", 9, null), agent("d", 60, null)]);
  for (const s of before.spots) assert.deepEqual([spot(after, s.node.id).x, spot(after, s.node.id).y], [s.x, s.y]);
  assert.deepEqual(together(treesOf({ asks: [ask("m")], helpers: [agent("a", 0, 1), agent("b", 2, 3), agent("c", 200, null)], parts: [] })[0]!.kids[0]!.kids).map((r) => r.length), [1, 1, 1]);
});

test("60 agents, some deep, at every width: nothing lies on something else and it is as wide as its place", () => {
  const all = Array.from({ length: 60 }, (_, i) => agent(`n${i}`, i * 9, i % 7 === 0 ? null : i * 9 + 20 + (i % 5) * 10, i % 4 === 1 ? `n${i - 1}` : i % 8 === 2 ? `n${i - 1}` : null));
  for (const room of [350, 520, 800, 1300]) {
    const p = draw(all, room);
    assert.equal(p.spots.length, 62);
    assert.deepEqual(overlaps(p), []);
    assert.ok(inside(p) && p.width <= room, `${p.width} in ${room}`);
  }
  assert.ok(draw(Array.from({ length: 60 }, (_, i) => agent(`n${i}`, i, null)), 520).height < 3000);
});

test("a connected repo has its own agents under it, each time it got something to do", () => {
  const part: PartLine = { agent: true, problem: null, projectId: "p2", worktreeState: "ready", threadId: "t2", branch: "total", order: null, repo: "api", title: "API part", runState: "running", badge: null, given: [{ askId: "m", at: at(3) }, { askId: "m2", at: at(500) }], helpers: [agent("x", 10, 20, null, "o"), agent("y", 510, null, null, "o")] };
  const [first, second] = treesOf({ asks: [ask("m"), ask("m2", 490)], helpers: [agent("a", 1, 9)], parts: [part] });
  const kids = (n: typeof first) => n!.kids[0]!.kids.map((k) => [k.is, k.works, k.kids.map((x) => x.id)]);
  assert.deepEqual(kids(first), [["agent", false, []], ["repo", false, ["x"]]]);
  assert.deepEqual(kids(second), [["repo", true, ["y"]]]);
  assert.deepEqual(together(first!.kids[0]!.kids).map((r) => r.length), [1, 1], "the repo is not in the row of the agents");
  assert.deepEqual([first!, second!].map((n) => n.kids[0]!.is === "main" && n.kids[0]!.repos), [["api"], ["api"]], "the main agent names it");
  assert.equal(count(first!), 2);
  assert.deepEqual(overlaps(layoutTree(first!, 520)), []);
});

test("arrow keys go to the nearest one that way", () => {
  const p = draw([agent("a", 0, 30), agent("b", 1, 30), agent("c", 100, null)]);
  const go = (from: string, key: string) => nextTo(p.spots, spot(p, from), key)?.node.id;
  assert.deepEqual([go("a", "ArrowRight"), go("b", "ArrowLeft"), go("a", "ArrowDown"), go("c", "ArrowUp"), go("a", "ArrowUp"), go("b", "ArrowRight"), go("m", "ArrowUp")], ["b", "a", "c", "a", "m main", undefined, undefined]);
});

test("a repo the user added by hand stands with the newest message", () => {
  const part: PartLine = { agent: true, problem: null, projectId: "p2", worktreeState: "ready", threadId: "t2", branch: "total", order: null, repo: "api", title: "API part", runState: "idle", badge: null, given: [], helpers: [] };
  const [first, second] = treesOf({ asks: [ask("m"), ask("m2", 490)], helpers: [], parts: [part] });
  assert.equal(first!.kids[0]!.kids.length, 0);
  assert.deepEqual(second!.kids[0]!.kids.map((k) => k.is === "repo" && k.part.repo), ["api"]);
});
