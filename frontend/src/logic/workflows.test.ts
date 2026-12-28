import assert from "node:assert/strict";
import { test } from "node:test";
import type { FlowJob, FlowLine, FlowRun, FlowRunRow, Workflow } from "../../../shared/workflows.ts";
import { readRoute, workflowsHref } from "./route.ts";
import { firstJob, fixFrom, fixText, grouped, lasted, limitText, mayFollow, mayRun, asksFirst, placeText, startsText, usual } from "./workflows.ts";

const job = (name: string, state: FlowJob["state"], steps: FlowJob["steps"] = []): FlowJob => ({ key: name, name, state, note: null, needs: [], steps, startedAt: null, endedAt: null });
const flow = (more: Partial<Workflow> = {}): Workflow => ({ file: "ci.yml", name: "CI", events: ["push", "pull_request"], inputs: [], jobs: [], keys: [], problem: null, auto: false, last: null, ...more });

test("the address keeps the repo and the run, in capitals and without", () => {
  assert.equal(workflowsHref(), "/automations/workflows");
  assert.deepEqual(readRoute(workflowsHref("Ab-1", "Run-2")), { page: "automations", rest: ["workflows", "Ab-1", "Run-2"] });
  assert.deepEqual(readRoute("/automations/ticket:app-1"), { page: "automations", rest: ["ticket:APP-1"] });
});

test("what starts a workflow and what can't run here is said in words", () => {
  assert.equal(startsText(flow()), "A push, a pull request");
  assert.equal(startsText(flow({ events: [] })), "Only used by other workflows");
  assert.equal(mayRun(flow({ events: [] })), false);
  assert.equal(mayRun(flow({ problem: "Line 3." })), false);
  const input = { name: "version", about: "", kind: "text" as const, options: [], usual: "", needed: true };
  assert.equal(mayFollow(flow({ events: ["workflow_dispatch"], inputs: [input] })), false);
  assert.equal(mayFollow(flow({ events: ["push", "workflow_dispatch"], inputs: [input] })), true);
  const a = { id: "a", name: "Test", needs: [], notHere: null };
  const b = { id: "b", name: "Image", needs: [], notHere: "It needs a container." };
  assert.deepEqual(usual([flow({ jobs: [a] }), flow({ file: "x", jobs: [b] }), flow({ file: "release", jobs: [a], events: ["workflow_dispatch"] })]), ["ci.yml"]);
  assert.equal(limitText(flow({ jobs: [a] })), null);
  assert.equal(limitText(flow({ jobs: [a, b] })), "Image can’t run here. It needs a container.");
  assert.equal(limitText(flow({ jobs: [b] })), "Can’t run here. It needs a container.");
  assert.equal(placeText({ branch: "x", folder: "own", unsaved: 1 }), "The folder you opened, with 1 file not committed yet");
  assert.equal(placeText({ branch: "x", folder: null, unsaved: 0 }), "The last commit");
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
  assert.deepEqual(fixFrom("x", [{ branch: "x", folder: "own", unsaved: 0 }]), { here: true });
  assert.deepEqual(fixFrom("x", [{ branch: "x", folder: "copy", unsaved: 0 }]), { branch: "x" });
});

test("one that asks for something first gets the dialog, the others start at once", () => {
  const input = { name: "to", about: "", kind: "text" as const, options: [], usual: "x", needed: false };
  assert.equal(asksFirst(flow({ events: ["push"], inputs: [input] })), false);
  assert.equal(asksFirst(flow({ events: ["workflow_dispatch"], inputs: [input] })), true);
});
