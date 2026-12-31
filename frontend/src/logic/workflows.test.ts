import assert from "node:assert/strict";
import { test } from "node:test";
import type { FlowJob, FlowLine, FlowRun, FlowRunRow, Workflow } from "../../../shared/workflows.ts";
import { readRoute } from "./route.ts";
import { addLines, firstJob, fixText, grouped, lasted, limitText, mayFollow, mayRun, asksFirst, startsText, usual } from "./workflows.ts";

const job = (name: string, state: FlowJob["state"], steps: FlowJob["steps"] = []): FlowJob => ({ key: name, name, state, note: null, needs: [], steps, startedAt: null, endedAt: null });
const flow = (more: Partial<Workflow> = {}): Workflow => ({ file: "ci.yml", name: "CI", events: ["push", "pull_request"], inputs: [], jobs: [], keys: [], problem: null, auto: false, last: null, ...more });

test("links to the page the workflows once had lead to Automations in Settings, a ticket to the Inbox", () => {
  assert.deepEqual(readRoute("/automations/workflows/Ab-1/Run-2"), { page: "settings", rest: ["automations"] });
  assert.deepEqual(readRoute("/automations/ticket:app-1"), { page: "inbox", rest: ["ticket:APP-1"] });
});

test("what starts a workflow and what can't run here is said in words", () => {
  assert.equal(startsText(flow()), "A push, a pull request");
  assert.equal(startsText(flow({ events: [] })), "Only used by other workflows");
  assert.equal(mayRun(flow({ events: [] })), false);
  assert.equal(mayRun(flow({ problem: "Line 3." })), false);
  const input = { name: "version", about: "", kind: "text" as const, options: [], usual: "", needed: true };
  assert.equal(mayFollow(flow({ events: ["workflow_dispatch"], inputs: [input] })), false);
  assert.equal(mayFollow(flow({ events: ["push", "workflow_dispatch"], inputs: [input] })), true);
  const a = { id: "a", name: "Test", needs: [], notHere: null, wants: [], docker: null };
  const b = { id: "b", name: "Image", needs: [], notHere: "It needs a container.", wants: [], docker: null };
  assert.deepEqual(usual([flow({ jobs: [a] }), flow({ file: "x", jobs: [b] }), flow({ file: "release", jobs: [a], events: ["workflow_dispatch"] })]), ["ci.yml"]);
  assert.equal(limitText(flow({ jobs: [a] })), null);
  assert.equal(limitText(flow({ jobs: [a, b] })), "Image can’t run here. It needs a container.");
  assert.equal(limitText(flow({ jobs: [b] })), "Can’t run here. It needs a container.");
  assert.equal(limitText(flow({ jobs: [{ ...b, notHere: "Docker is not running.", docker: "off" }] })), "Can’t run yet. Docker is not running.");
});

test("times: not begun, over, and still going", () => {
  assert.equal(lasted({ startedAt: null, endedAt: null }, 0), "");
  assert.equal(lasted({ startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:01:12.000Z" }, 0), "1 min 12 s");
  assert.equal(lasted({ startedAt: "2026-01-01T00:00:00.000Z", endedAt: null }, Date.parse("2026-01-01T00:00:05.000Z")), "5 s");
});

test("the job to look at first is the one that failed, then one that runs", () => {
  assert.equal(firstJob([job("a", "passed"), job("b", "running"), job("c", "failed")])?.name, "c");
  assert.equal(firstJob([job("a", "passed"), job("b", "running")])?.name, "b");
  assert.equal(firstJob([]), null);
});

test("lines of a group stand in it, the numbers go on", () => {
  const line = (kind: FlowLine["kind"], text: string): FlowLine => ({ step: 0, kind, text });
  const [a, g, z] = grouped([line("out", "a"), line("group", "Install"), line("out", "b"), line("error", "c"), line("end", ""), line("out", "z")]);
  assert.equal(a?.n, 1);
  assert.ok(g?.kind === "group" && g.title === "Install" && g.lines.map((l) => l.n).join() === "3,4");
  assert.equal(z?.n, 6);
});

test("a chat is told what failed and works where the branch is", () => {
  const step = { name: "Tests", state: "failed" as const, note: null, startedAt: null, endedAt: null };
  const text = fixText({ name: "CI", file: "ci.yml", branch: "x", number: 4, jobs: [job("unit", "failed", [step]), job("lint", "passed")] } as unknown as FlowRun);
  assert.match(text, /“CI” \(ci\.yml\) failed on the branch x, run 4\.\n- unit: Tests\n/);
  assert.doesNotMatch(text, /lint/);
});

test("one that asks for something first gets the dialog, the others start at once", () => {
  const input = { name: "to", about: "", kind: "text" as const, options: [], usual: "x", needed: false };
  assert.equal(asksFirst(flow({ events: ["push"], inputs: [input] })), false);
  assert.equal(asksFirst(flow({ events: ["workflow_dispatch"], inputs: [input] })), true);
});

test("a long log is put under its steps in the order it came", () => {
  const of = new Map<number, FlowLine[]>();
  const say = (step: number, text: string): FlowLine => ({ step, kind: "out", text });
  addLines(of, [say(0, "a"), say(1, "b"), say(0, "c")]);
  addLines(of, [say(1, "d")]);
  assert.deepEqual([...of].map(([step, lines]) => [step, lines.map((l) => l.text).join("")]), [[0, "ac"], [1, "bd"]]);
  // Copied for every line, this many would take minutes.
  for (let i = 0; i < 20; i += 1) addLines(of, Array.from({ length: 20_000 }, (_, n) => say(2, String(n))));
  assert.equal(of.get(2)!.length, 400_000);
});
