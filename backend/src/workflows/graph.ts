import { join } from "node:path";
import type { FlowJob, FlowState } from "../../../shared/workflows.ts";
import { type Code, readIn } from "./code.ts";
import { asText, filled, filledText, holds, type Scope, truthy, type Value } from "./expr.ts";
import { Job, type JobResult, wordsOf } from "./job.ts";
import type { JobLog } from "./log.ts";
import { type Containers, noServices, ofTheUser, Services, servicesOf } from "./services.ts";
import { combinations, comboText, inputsOf, jobsOf, listOf, type Map as Fields, mapOf, notHere, parse, WorkflowError } from "./read.ts";

// One run: which job waits for which, every combination of a matrix, and workflows that use others of the same repo.

const MAX_DEEP = 4;

export interface GraphInput {
  flow: Fields;
  github: Fields;
  inputs: Value;
  code: Code;
  /** Deleted afterwards. */
  work: string;
  files: string;
  standIns: string;
  /** The rows the page shows. Filled and kept up to date here. */
  rows: FlowJob[];
  signal: AbortSignal;
  docker: Containers | undefined;
  /** The id of the run. */
  run: string;
  /** Waits until there is room for one more job on this computer; gives back how to make room again. */
  room(signal: AbortSignal): Promise<() => void>;
  logOf(row: FlowJob): JobLog;
  changed(): void;
  summary(text: string): void;
}
type Result = JobResult | "skipped";
interface Done {
  result: Result;
  outputs: Record<string, string>;
}

export function firstRows(flow: Fields): FlowJob[] {
  return jobsOf(flow).map(([id, job]) => ({ key: id, name: asText(job.name).includes("${{") ? id : asText(job.name) || id, state: "waiting", note: null, needs: listOf(job.needs).map(asText), steps: [], startedAt: null, endedAt: null }));
}

export async function runGraph(input: GraphInput): Promise<void> {
  input.rows.splice(0, input.rows.length, ...firstRows(input.flow));
  await level(input, input.flow, input.inputs, "", 0, input.signal);
}

/** The jobs of one file. `under` = what their keys begin with. */
async function level(input: GraphInput, flow: Fields, inputs: Value, under: string, deep: number, signal: AbortSignal): Promise<{ result: Result; outputs: Record<string, string> }> {
  const jobs = new Map(jobsOf(flow));
  const going = new Map<string, Promise<Done>>();
  const contexts = { github: input.github, inputs, vars: {}, secrets: { GITHUB_TOKEN: "" } };
  const start = (id: string): Promise<Done> => {
    let found = going.get(id);
    if (!found) {
      const job = jobs.get(id)!;
      const needs = listOf(job.needs).map(asText);
      const before = needs.map(start);
      found = Promise.all(before).then((all) => one(id, job, Object.fromEntries(needs.map((n, i) => [n, all[i]!]))));
      going.set(id, found);
    }
    return found;
  };

  const one = async (id: string, job: Fields, needs: Record<string, Done>): Promise<Done> => {
    const first = input.rows.find((r) => r.key === under + id)!;
    const end = (state: FlowState, note: string | null, result: Result): Done => {
      Object.assign(first, { state, note });
      input.changed();
      return { result, outputs: {} };
    };
    if (signal.aborted) return end("stopped", null, "cancelled");
    const results = Object.values(needs).map((n) => n.result);
    const base: Scope = {
      contexts: { ...contexts, needs: needs as unknown as Value },
      functions: { success: () => results.every((r) => r === "success"), failure: () => results.includes("failure"), always: () => true, cancelled: () => false },
    };
    try {
      if (!holds(job.if, base)) {
        const [bad] = Object.entries(needs).find(([, n]) => n.result !== "success") ?? [];
        return end("skipped", bad === undefined ? "Skipped: its condition is not met." : `Skipped, as “${input.rows.find((r) => r.key === under + bad)?.name ?? bad}” did not go through.`, "skipped");
      }
      const strategy = mapOf(filled(job.strategy, base));
      const all = combinations(strategy.matrix ?? null);
      if (all.length === 0) return end("skipped", "Skipped: its matrix is empty.", "skipped");
      const several = strategy.matrix !== undefined;
      const rows = all.map((combo, i): FlowJob => {
        const given = asText(job.name);
        const name = given === "" ? id : filledText(given, { contexts: { ...base.contexts, matrix: combo } });
        const own = several && !given.includes("matrix.") && comboText(combo) !== "" ? `${name} (${comboText(combo)})` : name;
        return { ...first, key: i === 0 ? first.key : `${first.key} ${i + 1}`, name: deep === 0 ? own : `${first.name.split(" / ").slice(0, -1).join(" / ")} / ${own}`, steps: [] };
      });
      Object.assign(first, rows[0]!);
      rows[0] = first;
      input.rows.splice(input.rows.indexOf(first) + 1, 0, ...rows.slice(1));
      input.changed();

      const others = new AbortController();
      const at = AbortSignal.any([signal, others.signal]);
      const most = Number(asText(strategy["max-parallel"])) || Infinity;
      const left = rows.map((row, i) => ({ row, combo: all[i]!, i }));
      const done: Done[] = [];
      const worker = async () => {
        for (let next = left.shift(); next; next = left.shift()) {
          const { row, combo, i } = next;
          const scope: Scope = { ...base, contexts: { ...base.contexts, matrix: combo, strategy: { "fail-fast": strategy["fail-fast"] ?? true, "job-index": i, "job-total": all.length, "max-parallel": Number.isFinite(most) ? most : all.length } } };
          const out = await withOne(id, job, row, scope, at);
          done.push(out);
          if (out.result === "failure" && strategy["fail-fast"] !== false && rows.length > 1) others.abort();
        }
      };
      await Promise.all(Array.from({ length: Math.min(most, rows.length) }, worker));
      if (others.signal.aborted && !signal.aborted) for (const r of rows) if (r.state === "stopped") r.note = "Stopped, as another one of these failed.";
      input.changed();
      const has = (r: Result) => done.some((d) => d.result === r);
      return { result: has("failure") ? "failure" : has("cancelled") ? "cancelled" : has("success") ? "success" : "skipped", outputs: Object.assign({}, ...done.map((d) => Object.fromEntries(Object.entries(d.outputs).filter(([, v]) => v !== "")))) as Record<string, string> };
    } catch (err) {
      return end("failed", wordsOf(err), "failure");
    }
  };

  /** One job with one combination. */
  const withOne = async (id: string, job: Fields, row: FlowJob, scope: Scope, at: AbortSignal): Promise<Done> => {
    const end = (state: FlowState, note: string | null, result: Result, outputs: Record<string, string> = {}): Done => {
      Object.assign(row, { state, note: note ?? row.note, endedAt: row.startedAt === null ? null : new Date().toISOString() });
      input.changed();
      return { result, outputs };
    };
    try {
      if (at.aborted) return end("stopped", null, "cancelled");
      if (job.uses !== undefined) {
        const uses = asText(job.uses);
        if (!uses.startsWith("./")) return end("not_here", `It uses a workflow of another repo: ${uses.split("@")[0]}.`, "skipped");
        if (deep >= MAX_DEEP) throw new WorkflowError("Workflows use each other too deep.");
        const text = readIn(input.code.folder, uses);
        if (text === null) throw new WorkflowError(`It uses ${uses}, which is not there.`);
        const inner = parse(text);
        const given = mapOf(filled(job.with, scope));
        const wants = Object.fromEntries(inputsOf(inner, "workflow_call").map((i) => [i.name, i.kind === "yes_no" ? i.usual === "true" : i.usual]));
        const rows = firstRows(inner).map((r): FlowJob => ({ ...r, key: `${row.key} / ${r.key}`, name: `${row.name} / ${r.name}` }));
        // Its own jobs stand in its place.
        input.rows.splice(input.rows.indexOf(row), 1, ...rows);
        input.changed();
        return await level(input, inner, { ...wants, ...given }, `${row.key} / `, deep + 1, at);
      }
      const no = notHere(job, filled(job["runs-on"], scope));
      if (no !== null) return end("not_here", no, "skipped");
      const wanted = servicesOf(job, scope);
      const without = await noServices(wanted, input.docker);
      if (without !== null) return end("not_here", without.why, "skipped");
      const free = await input.room(at);
      if (at.aborted) return free(), end("stopped", null, "cancelled");
      const services = new Services(wanted, input.docker, input.run);
      try {
        await services.plan();
        const closedPorts = [...new Set([...services.moved.keys(), ...(await ofTheUser())])];
        Object.assign(row, { state: "running", startedAt: new Date().toISOString() });
        input.changed();
        const mine = new Job({
          row,
          given: job,
          contexts: { ...scope.contexts, github: { ...input.github, job: id } },
          env: flow.env ?? null,
          defaults: mapOf(flow.defaults),
          root: join(input.work, `job-${input.rows.indexOf(row)}-${Date.now().toString(36)}`),
          standIns: input.standIns,
          code: input.code,
          files: input.files,
          services,
          closedPorts,
          log: input.logOf(row),
          signal: at,
          changed: input.changed,
          summary: input.summary,
        });
        const { result, outputs } = await mine.run();
        if (result === "cancelled") return end("stopped", null, result);
        if (result === "failure") {
          if (truthy(filled(job["continue-on-error"], scope))) return end("failed", "The workflow lets this job fail.", "success", outputs);
          return end("failed", null, result);
        }
        return end(row.steps.some((s) => s.state === "not_here") ? "partly" : "passed", null, result, outputs);
      } finally {
        await services.end();
        free();
      }
    } catch (err) {
      return end("failed", wordsOf(err), "failure");
    }
  };

  let all: Done[];
  try {
    // A mistake in the file is seen before anything runs.
    for (const id of jobs.keys()) check(jobs, id, []);
    all = await Promise.all([...jobs.keys()].map(start));
  } catch (err) {
    if (deep === 0) throw err;
    for (const r of input.rows) if (r.key.startsWith(under)) Object.assign(r, { state: "failed", note: wordsOf(err) });
    return { result: "failure", outputs: {} };
  }
  const outputs: Record<string, string> = {};
  const byId = Object.fromEntries([...jobs.keys()].map((id, i) => [id, all[i]!])) as unknown as Value;
  for (const [name, given] of Object.entries(mapOf(mapOf(mapOf(flow.on).workflow_call).outputs))) outputs[name] = filledText(mapOf(given).value, { contexts: { ...contexts, jobs: byId } });
  const has = (r: Result) => all.some((d) => d.result === r);
  return { result: has("failure") ? "failure" : has("cancelled") ? "cancelled" : has("success") ? "success" : "skipped", outputs };
}

function check(jobs: ReadonlyMap<string, Fields>, id: string, on: readonly string[]): void {
  if (on.includes(id)) throw new WorkflowError(`The jobs ${on.join(", ")} wait for each other.`);
  for (const n of listOf(jobs.get(id)!.needs).map(asText)) {
    if (!jobs.has(n)) throw new WorkflowError(`The job “${id}” waits for “${n}”, which is not there.`);
    check(jobs, n, [...on, id]);
  }
}

/** How a run went, from its jobs. One that may fail does not count. */
export function stateOf(rows: readonly FlowJob[], stopped: boolean): FlowState {
  if (rows.some((r) => r.state === "failed" && r.note !== "The workflow lets this job fail.")) return "failed";
  if (stopped) return "stopped";
  const ran = rows.filter((r) => r.state === "passed" || r.state === "partly");
  if (ran.length === 0) return rows.some((r) => r.state === "not_here") ? "not_here" : "skipped";
  return rows.some((r) => r.state === "partly" || r.state === "not_here") ? "partly" : "passed";
}
