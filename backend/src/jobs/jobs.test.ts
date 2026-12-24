import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Limits } from "../guardrails/limits.ts";
import { AppError } from "../lib/errors.ts";
import { until } from "../test/fakeClaude.ts";
import { skillsHome } from "../test/skillsHome.ts";
import { Jobs, type Ask, type AskClaude } from "./jobs.ts";

function setup(t: TestContext, ask: AskClaude = (async (i) => (i.spent(0.5), { said: i.prompt })) as AskClaude) {
  const home = skillsHome(t);
  const limits = new Limits(home.db, home.settings);
  const told: string[] = [];
  home.changes.listen((w) => told.push(w));
  return { ...home, limits, told, jobs: new Jobs(home.db, home.changes, limits, ask) };
}
const job = (commandId: string, prompt = "hi") => ({ commandId, kind: "agent" as const, projectId: null, asked: { prompt }, costs: "agent", work: (ask: Ask) => ask<{ said: string }>({ system: "", prompt, schema: {} }) });

test("a job goes on by itself, starts once per click, is counted, kept and told", async (t) => {
  const { jobs, limits, told } = setup(t);
  const j = jobs.start(job("c1"));
  assert.equal(j.status, "running");
  assert.equal(jobs.start(job("c1")).id, j.id);
  await until(() => jobs.get(j.id).status === "done", "the job");
  assert.deepEqual([jobs.get(j.id).result, limits.today(), told], [{ said: "hi" }, 0.5, ["jobs", "jobs"]]);
  jobs.start(job("c2", "second"));
  assert.deepEqual(jobs.list("agent", null).map((x) => (x.asked as { prompt: string }).prompt), ["hi", "second"]);
  assert.deepEqual(jobs.list("agent", "p1"), []);
  jobs.forget(j.id);
  assert.throws(() => jobs.get(j.id), /not there any more/);
});

test("stopped, failed, and closed with the app: each says so", async (t) => {
  const waits = ((i) => new Promise((_, no) => (i.prompt === "bad" ? no(new AppError("busy", "Claude took too long.")) : i.signal?.addEventListener("abort", () => no(new AppError("conflict", "Stopped.")))))) as AskClaude;
  const { jobs, db, changes, limits } = setup(t, waits);
  const a = jobs.start(job("a"));
  await Promise.resolve();
  jobs.stop(a.id);
  await until(() => jobs.get(a.id).status === "stopped", "stop");
  const b = jobs.start(job("b", "bad"));
  await until(() => jobs.get(b.id).status === "failed", "fail");
  assert.equal(jobs.get(b.id).error, "Claude took too long.");
  const c = jobs.start(job("c"));
  new Jobs(db, changes, limits, waits).recover();
  assert.match(jobs.get(c.id).error!, /app was closed/);
  jobs.close();
});
