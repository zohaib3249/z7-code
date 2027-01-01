import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FlowJob, FlowRun, FlowRunRow, FlowStart, FlowState, RelatedFlows, Workflow, WorkflowMethods } from "../../../shared/workflows.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Changes } from "../lib/changes.ts";
import { cloneAt } from "../lib/clone.ts";
import { AppError } from "../lib/errors.ts";
import { lockProblem } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import { type Code, deepen, folderOf, getCode, headsOf, placesOf, readIn } from "./code.ts";
import type { Value } from "./expr.ts";
import { runGraph, stateOf } from "./graph.ts";
import { wordsOf } from "./job.ts";
import { JobLog, readLog } from "./log.ts";
import { type Containers, noServices, sweep } from "./services.ts";
import { aboutFile, eventsOf, inputsOf, parse, WorkflowError } from "./read.ts";

const FOLDER = ".github/workflows";
/** In the app's folder: what is kept of each run. */
export const RUNS_FOLDER = "workflows";
const KEEP = 50;
const SHOWN = 30;
const LOOK_MS = 5_000;
/** An older commit came from somewhere else: a branch that was fetched or taken from another. */
const FRESH_MS = 10 * 60_000;
const MAX_SUMMARY = 200_000;
const OPEN = "('waiting', 'running')";
const START_TEXT = `#!/bin/sh
# Put here by Z7 Code: workflows are written for Linux, where these are.
`;
const STAND_INS: Record<string, string> = {
  sudo: 'while :; do case "$1" in -u|-g|-h|-p) shift 2 ;; -*) shift ;; *) break ;; esac; done\n[ $# -eq 0 ] && exit 0\nexec env "$@"',
  "apt-get": 'echo "::warning::Left out, as this is not Linux: apt-get $*. If a later step misses a program, install it with Homebrew."',
  apt: 'echo "::warning::Left out, as this is not Linux: apt $*. If a later step misses a program, install it with Homebrew."',
  corepack: "exit 0",
  nproc: "exec getconf _NPROCESSORS_ONLN",
  sha256sum: 'exec shasum -a 256 "$@"',
};

interface Row {
  id: string; number: number; project_id: string; file: string; name: string; event: string; inputs_json: string; branch: string; sha: string; title: string; unsaved: number;
  by_whom: FlowRunRow["by"]; state: FlowState; note: string | null; jobs_json: string; summary: string; created_at: string; started_at: string | null; ended_at: string | null;
}
const rowOf = (r: Row): FlowRunRow => ({ id: r.id, number: r.number, projectId: r.project_id, file: r.file, name: r.name, event: r.event, branch: r.branch, sha: r.sha, title: r.title, unsaved: r.unsaved, by: r.by_whom, state: r.state, note: r.note, createdAt: r.created_at, startedAt: r.started_at, endedAt: r.ended_at });
const now = () => new Date().toISOString();
const workOf = (id: string) => join(realPath(tmpdir()), `z7-wf-${createHash("sha256").update(id).digest("hex").slice(0, 10)}`);

export interface WorkflowsDeps {
  db: DatabaseSync;
  store: Pick<ChatStore, "listProjects">;
  changes: Changes;
  dataDir: string;
  /** For what jobs want beside them. */
  docker?: Containers;
  /** Jobs at once on this computer. */
  atOnce?: number;
  /** Code links from Settings: pairs of repos (name + folder of the other). */
  codeLinks?: () => readonly { repo: string; with: string; folder: string }[];
}

/** The workflows of the repos, run here. */
export class Workflows {
  private readonly deps: WorkflowsDeps;
  private readonly going = new Map<string, { stop: AbortController; rows: FlowJob[]; done: Promise<void>; summary: string }>();
  private readonly queue: (() => void)[] = [];
  private free: number;
  private timer: NodeJS.Timeout | undefined;
  /** Commits that were there already, per repo. */
  private readonly known = new Map<string, Set<string>>();
  private looking = false;

  constructor(deps: WorkflowsDeps) {
    this.deps = deps;
    this.free = deps.atOnce ?? Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  }

  start(): void {
    const { db } = this.deps;
    const left = db.prepare(`SELECT id, jobs_json FROM workflow_runs WHERE state IN ${OPEN}`).all() as { id: string; jobs_json: string }[];
    for (const { id, jobs_json } of left) {
      const jobs = (JSON.parse(jobs_json) as FlowJob[]).map((j) => (isOpen(j.state) ? { ...j, state: "stopped", steps: j.steps.map((s) => (isOpen(s.state) ? { ...s, state: "stopped" } : s)) } : j));
      db.prepare("UPDATE workflow_runs SET state = 'stopped', note = ?, jobs_json = ?, ended_at = ? WHERE id = ?").run("Z7 Code was closed while it ran. Run it again.", JSON.stringify(jobs), now(), id);
      rmSync(workOf(id), { recursive: true, force: true });
    }
    if (this.deps.docker) void sweep(this.deps.docker, left.map((r) => r.id)).catch((err: unknown) => console.error("containers of workflows that broke off could not be removed", err));
    this.timer = setInterval(() => void this.look(), LOOK_MS).unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    for (const { stop } of this.going.values()) stop.abort();
    await Promise.all([...this.going.values()].map((g) => g.done));
  }

  private top(projectId: string): string | null {
    const project = this.deps.store.listProjects().find((p) => p.id === projectId);
    if (!project) throw new AppError("not_found", "This repo is not open any more. Pick another one.");
    return cloneAt(project.rootPath)?.top ?? null;
  }
  private filesOf(top: string): string[] {
    try {
      return readdirSync(join(top, FOLDER)).filter((f) => /\.ya?ml$/.test(f)).sort();
    } catch {
      return [];
    }
  }

  /** `branch` = as it is there, with the files of the folder it is worked on in. */
  async get(projectId: string, branch?: string): Promise<WorkflowMethods["workflows.get"]["result"]> {
    const top = this.top(projectId);
    if (top === null) return { workflows: [], places: [] };
    const auto = this.autoOf(projectId);
    const folder = branch === undefined ? top : await folderOf(top, branch);
    const last = new Map((this.deps.db.prepare("SELECT file, id, state, max(created_at) FROM workflow_runs WHERE project_id = ? AND (? IS NULL OR branch = ?) GROUP BY file").all(projectId, branch ?? null, branch ?? null) as { file: string; id: string; state: FlowState }[]).map((r) => [r.file, { id: r.id, state: r.state }]));
    const workflows = this.filesOf(folder).map((file): Workflow => ({ ...aboutFile(file, readIn(folder, join(FOLDER, file)) ?? ""), auto: auto.has(file), last: last.get(file) ?? null }));
    for (const j of workflows.flatMap((w) => w.jobs)) {
      if (j.notHere !== null) continue;
      const no = await noServices(j.wants.map((image) => ({ image })), this.deps.docker);
      if (no) [j.notHere, j.docker] = [no.why, no.docker];
    }
    return { workflows, places: await placesOf(top, branch) };
  }

  /** Workflows of other repos that stand beside the chat's own: git submodules and code-linked repos from Settings. */
  async related(projectId: string): Promise<WorkflowMethods["workflows.related"]["result"]> {
    const top = this.top(projectId);
    if (top === null) return { related: [] };
    const out: RelatedFlows[] = [];
    const seen = new Set<string>([top]);
    const project = this.deps.store.listProjects().find((p) => p.id === projectId);
    const thisName = project ? project.rootPath.split("/").filter(Boolean).pop() ?? "" : "";
    const add = async (folder: string, label: string, relation: "submodule" | "link"): Promise<void> => {
      if (seen.has(folder) || !existsSync(join(folder, FOLDER))) return;
      seen.add(folder);
      const workflows = this.filesOf(folder).map((file): Workflow => ({ ...aboutFile(file, readIn(folder, join(FOLDER, file)) ?? ""), auto: false, last: null }));
      if (workflows.length === 0) return;
      // Recent runs for this folder: nothing is in the DB for unregistered repos; show only the files.
      out.push({ label, relation, branch: null, workflows, runs: [] });
    };
    // Submodules: read .gitmodules, each `path = ...` is a folder under top.
    try {
      const text = readFileSync(join(top, ".gitmodules"), "utf8");
      for (const m of text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) {
        const sub = join(top, m[1]!);
        await add(sub, m[1]!, "submodule");
      }
    } catch {
      // No .gitmodules: fine.
    }
    // Code links from Settings: pair this repo with another folder.
    for (const link of this.deps.codeLinks?.() ?? []) {
      if (link.repo !== thisName && link.with !== thisName) continue;
      await add(link.folder, link.folder.split("/").filter(Boolean).pop() ?? link.folder, "link");
    }
    return { related: out };
  }

  runs(projectId: string, { file, branch }: { file?: string | undefined; branch?: string | undefined } = {}): WorkflowMethods["workflows.runs"]["result"] {
    const of = "FROM workflow_runs WHERE project_id = ? AND (? IS NULL OR file = ?) AND (? IS NULL OR branch = ?)";
    const which = [projectId, file ?? null, file ?? null, branch ?? null, branch ?? null];
    // Without the jobs, which are most of a row.
    const rows = this.deps.db.prepare(`SELECT id, number, project_id, file, name, event, branch, sha, title, unsaved, by_whom, state, note, created_at, started_at, ended_at ${of} ORDER BY created_at DESC, number DESC LIMIT ${SHOWN}`).all(...which) as unknown as Row[];
    const { n } = this.deps.db.prepare(`SELECT count(*) AS n ${of}`).get(...which) as { n: number };
    return { runs: rows.map(rowOf), more: n - rows.length };
  }

  private row(id: string): Row {
    const row = this.deps.db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id) as unknown as Row | undefined;
    if (!row) throw new AppError("not_found", "This run is not kept any more. Only the newest ones are.");
    return row;
  }

  /** `seen` = the user has it open. */
  run(id: string, seen = false): FlowRun {
    const row = this.row(id);
    if (seen && !isOpen(row.state) && this.deps.db.prepare("UPDATE workflow_runs SET seen = 1 WHERE id = ? AND seen = 0").run(id).changes > 0) this.tell();
    const live = this.going.get(id);
    const folder = join(this.folder(id), "files");
    const files = existsSync(folder) ? readdirSync(folder).map((name) => ({ name, bytes: sizeOf(join(folder, name)) })) : [];
    return { ...rowOf(row), jobs: live?.rows ?? (JSON.parse(row.jobs_json) as FlowJob[]), files, folder, summary: live?.summary ?? row.summary };
  }

  /** The folder of something it kept. Null = there is no such thing. */
  kept(id: string, name: string): string | null {
    const { files, folder } = this.run(id);
    return files.some((f) => f.name === name) ? join(folder, name) : null;
  }

  log(id: string, job: string, from: number): WorkflowMethods["workflows.log"]["result"] {
    this.row(id);
    return readLog(this.logAt(id, job), from);
  }

  /** The last lines of a job, or of one of its steps. */
  tail(id: string, job: string, step: number | null, most: number): string[] {
    const last: string[] = [];
    for (let from = 0; ; ) {
      const { lines, next } = this.log(id, job, from);
      for (const l of lines) if ((step === null || l.step === step) && l.kind !== "command" && l.kind !== "end") last.push(l.text);
      last.splice(0, last.length - most);
      if (next === from) return last;
      from = next;
    }
  }
  numbered(projectId: string, number: number): FlowRunRow | null {
    const row = this.deps.db.prepare("SELECT * FROM workflow_runs WHERE project_id = ? AND number = ?").get(projectId, number) as unknown as Row | undefined;
    return row ? rowOf(row) : null;
  }
  /** Quick: asked at the start of every chat. */
  has(projectId: string): boolean {
    try {
      const top = this.top(projectId);
      return top !== null && this.filesOf(top).length > 0;
    } catch {
      return false;
    }
  }

  private autoOf = (projectId: string) => new Set((this.deps.db.prepare("SELECT file FROM workflow_auto WHERE project_id = ?").all(projectId) as { file: string }[]).map((r) => r.file));
  setAuto(projectId: string, file: string, on: boolean): void {
    const top = this.top(projectId);
    if (on && (top === null || !this.filesOf(top).includes(file))) throw new AppError("not_found", `The workflow “${file}” is not there any more.`);
    this.deps.db.prepare(on ? "INSERT OR IGNORE INTO workflow_auto (project_id, file) VALUES (?, ?)" : "DELETE FROM workflow_auto WHERE project_id = ? AND file = ?").run(projectId, file);
    this.known.delete(projectId);
    if (on) void this.look();
    this.tell();
  }

  /** Is there a commit that was not there before? Those that are there when it is switched on don't count. */
  private async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      const projects = this.deps.db.prepare("SELECT DISTINCT project_id AS id FROM workflow_auto").all() as { id: string }[];
      const open = new Set(this.deps.store.listProjects().map((p) => p.id));
      for (const { id: projectId } of projects) {
        const top = open.has(projectId) ? this.top(projectId) : null;
        if (top === null) continue;
        const heads = await headsOf(top);
        const before = this.known.get(projectId);
        this.known.set(projectId, new Set([...(before ?? []), ...[...heads.values()].map((h) => h.sha)]));
        if (before === undefined) continue;
        for (const [branch, { sha, at }] of heads) {
          if (before.has(sha) || Date.now() - at > FRESH_MS) continue;
          before.add(sha);
          const wanted = this.autoOf(projectId);
          const here = this.filesOf(top).filter((f) => wanted.has(f));
          for (const r of this.deps.db.prepare(`SELECT id, file FROM workflow_runs WHERE project_id = ? AND branch = ? AND by_whom = 'auto' AND state IN ${OPEN}`).all(projectId, branch) as { id: string; file: string }[]) if (here.includes(r.file)) this.stopRun(r.id, "Stopped, as there is a newer commit.");
          // Each for itself: one that can't start holds up no other.
          for (const file of here) {
            try {
              await this.begin({ projectId, files: [file], branch, event: null, inputs: {} }, "auto");
            } catch (err) {
              console.error(`could not start the workflow ${file} after a commit`, err);
            }
          }
        }
      }
    } catch (err) {
      console.error("could not look for new commits to run workflows for", err);
    } finally {
      this.looking = false;
    }
  }

  stopRun(id: string, note: string | null = null): void {
    const live = this.going.get(id);
    if (!live) throw new AppError("conflict", "This run is over already.");
    if (note !== null) this.deps.db.prepare("UPDATE workflow_runs SET note = ? WHERE id = ?").run(note, id);
    live.stop.abort();
  }

  /** `commandId`: pressed twice, it runs once. */
  async begin({ projectId, files, branch, event, inputs }: FlowStart, by: FlowRunRow["by"], commandId: string = randomUUID()): Promise<string[]> {
    const { db } = this.deps;
    const problem = lockProblem("The workflow", true);
    if (problem) throw new AppError("conflict", problem);
    const top = this.top(projectId);
    if (top === null) throw new AppError("conflict", "This folder is not a Git repo, so there are no workflows in it.");
    if (files.length === 0) throw new AppError("bad_request", "Pick a workflow to run.");
    const from = await folderOf(top, branch);
    const all = this.filesOf(from);
    const plans = files.map((file, i) => {
      if (!all.includes(file)) throw new AppError("not_found", `The workflow “${file}” is not there any more.`);
      const about = aboutFile(file, readIn(from, join(FOLDER, file)) ?? "");
      if (about.problem) throw new AppError("conflict", `“${file}” can’t be read. ${about.problem}`);
      const how = event !== null && about.events.includes(event) ? event : about.events[0];
      if (how === undefined) throw new AppError("conflict", `“${about.name}” is only used by other workflows. Run one of those.`);
      if (how === "workflow_dispatch") for (const input of about.inputs) if (input.needed && !(inputs[input.name] ?? input.usual)) throw new AppError("bad_request", `“${about.name}” needs a value for “${input.name}”. Fill it in, then run it.`);
      return { id: i === 0 ? commandId : `${commandId}-${i + 1}`, file, name: about.name, event: how };
    });
    for (const p of plans) {
      if (db.prepare("SELECT 1 FROM workflow_runs WHERE id = ?").get(p.id)) continue;
      const { n } = db.prepare("SELECT coalesce(max(number), 0) + 1 AS n FROM workflow_runs WHERE project_id = ?").get(projectId) as { n: number };
      db.prepare("INSERT INTO workflow_runs (id, number, project_id, file, name, event, inputs_json, branch, by_whom, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)").run(p.id, n, projectId, p.file, p.name, p.event, JSON.stringify(inputs), branch, by, now());
      const live = { stop: new AbortController(), rows: [] as FlowJob[], summary: "", done: Promise.resolve() };
      this.going.set(p.id, live);
      live.done = this.go(top, this.row(p.id), live).finally(() => (this.going.delete(p.id), this.tell()));
    }
    this.tidy(projectId);
    this.tell();
    return plans.map((p) => p.id);
  }

  async again(id: string, commandId: string): Promise<string> {
    const r = this.row(id);
    return (await this.begin({ projectId: r.project_id, files: [r.file], branch: r.branch, event: r.event, inputs: JSON.parse(r.inputs_json) as Record<string, string> }, "you", commandId))[0]!;
  }

  /** Until all of these are over, or `ms` are gone. */
  async wait(ids: readonly string[], ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(ids.map((id) => this.going.get(id)?.done)), new Promise((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
  }

  private async go(top: string, row: Row, live: { stop: AbortController; rows: FlowJob[]; summary: string }): Promise<void> {
    const { db } = this.deps;
    const { signal } = live.stop;
    const work = workOf(row.id);
    const logs = new Map<string, JobLog>();
    const save = () => {
      db.prepare("UPDATE workflow_runs SET jobs_json = ?, summary = ? WHERE id = ?").run(JSON.stringify(live.rows), live.summary, row.id);
      this.tell();
    };
    let state: FlowState = "failed";
    let note: string | null = null;
    try {
      const folder = this.folder(row.id);
      for (const f of [folder, join(folder, "logs"), work]) mkdirSync(f, { recursive: true });
      db.prepare("UPDATE workflow_runs SET state = 'running', started_at = ? WHERE id = ?").run(now(), row.id);
      this.tell();
      const code = await getCode(top, join(work, "code"), { branch: row.branch, asCommitted: row.by_whom === "auto", signal });
      db.prepare("UPDATE workflow_runs SET sha = ?, title = ?, unsaved = ? WHERE id = ?").run(code.sha, code.title, code.unsaved, row.id);
      const text = readIn(code.folder, join(FOLDER, row.file));
      if (text === null) throw new WorkflowError(`“${row.file}” is not there on the branch “${row.branch}”.`);
      const flow = parse(text);
      if (/fetch-depth:\s*['"]?0/.test(text)) await deepen(top, code, signal);
      const inputs: { [k: string]: Value } = {};
      if (row.event === "workflow_dispatch") {
        const given = JSON.parse(row.inputs_json) as Record<string, string>;
        for (const i of inputsOf(flow)) inputs[i.name] = i.kind === "yes_no" ? (given[i.name] ?? i.usual) === "true" : (given[i.name] ?? i.usual);
      }
      const standIns = join(work, "stand-ins");
      mkdirSync(standIns);
      for (const [name, script] of Object.entries(STAND_INS)) writeFileSync(join(standIns, name), `${START_TEXT}${script}\n`, { mode: 0o755 });
      await runGraph({
        flow,
        github: githubOf(row, code, eventsOf(flow).includes(row.event) ? row.event : "push", inputs),
        inputs,
        code,
        work,
        files: join(folder, "files"),
        standIns,
        rows: live.rows,
        signal,
        docker: this.deps.docker,
        run: row.id,
        room: (s) => this.room(s),
        logOf: (job) => {
          const log = new JobLog(this.logAt(row.id, job.key));
          logs.set(job.key, log);
          return log;
        },
        changed: save,
        summary: (t) => void (live.summary = `${live.summary}${live.summary === "" ? "" : "\n\n"}${t}`.slice(0, MAX_SUMMARY)),
      });
      state = stateOf(live.rows, signal.aborted);
      if (state === "not_here") note = "Nothing of it can run on this computer.";
    } catch (err) {
      state = signal.aborted ? "stopped" : "failed";
      if (!signal.aborted) note = wordsOf(err);
      for (const j of live.rows) if (isOpen(j.state)) j.state = "stopped";
    }
    for (const log of logs.values()) log.write();
    db.prepare("UPDATE workflow_runs SET state = ?, note = coalesce(note, ?), jobs_json = ?, summary = ?, ended_at = ? WHERE id = ?").run(state, note, JSON.stringify(live.rows), live.summary, now(), row.id);
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }

  /** One more job at a time than there is room for waits here. */
  private async room(signal: AbortSignal): Promise<() => void> {
    if (this.free === 0) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
        signal.addEventListener("abort", () => {
          const at = this.queue.indexOf(resolve);
          if (at < 0) return;
          this.queue.splice(at, 1);
          resolve();
        }, { once: true });
      });
    }
    this.free -= 1;
    return () => {
      this.free += 1;
      this.queue.shift()?.();
    };
  }

  private folder = (id: string) => join(this.deps.dataDir, RUNS_FOLDER, id);
  private logAt = (id: string, job: string) => join(this.folder(id), "logs", `${encodeURIComponent(job).slice(0, 200)}.jsonl`);
  private tell = () => this.deps.changes.tell("workflows");

  private tidy(projectId: string): void {
    const old = this.deps.db.prepare(`SELECT id FROM workflow_runs WHERE project_id = ? AND state NOT IN ${OPEN} ORDER BY created_at DESC LIMIT -1 OFFSET ?`).all(projectId, KEEP) as { id: string }[];
    for (const { id } of old) {
      rmSync(this.folder(id), { recursive: true, force: true });
      this.deps.db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(id);
    }
  }
}

const isOpen = (s: FlowState) => s === "waiting" || s === "running";

function sizeOf(path: string): number {
  const about = statSync(path, { throwIfNoEntry: false });
  return about?.isDirectory() ? readdirSync(path, { recursive: true, withFileTypes: true }).reduce((n, f) => n + (f.isFile() ? statSync(join(f.parentPath, f.name)).size : 0), 0) : (about?.size ?? 0);
}

/** What a workflow is told about where it runs, as if GitHub had started it. */
function githubOf(row: Row, code: Code, event: string, inputs: { [k: string]: Value }): { [k: string]: Value } {
  const [owner, name] = code.repo.split("/") as [string, string];
  const ref = `refs/heads/${code.branch}`;
  const pull = event.startsWith("pull_request");
  const repository = { name, full_name: code.repo, owner: { login: owner }, default_branch: code.main, private: true };
  const sender = { login: owner };
  const events: Record<string, { [k: string]: Value }> = {
    push: { ref, before: code.before, after: code.sha, head_commit: { id: code.sha, message: code.title, author: { name: code.author } }, commits: [{ id: code.sha, message: code.title }] },
    pull_request: { action: "synchronize", number: 0, pull_request: { number: 0, title: code.title, draft: false, merged: false, labels: [], user: { login: owner }, head: { ref: code.branch, sha: code.sha, repo: { full_name: code.repo, fork: false } }, base: { ref: code.main, sha: code.before, repo: { full_name: code.repo } } } },
    workflow_dispatch: { inputs, ref },
    schedule: { schedule: "" },
    release: { action: "published", release: { tag_name: code.branch, name: code.branch, draft: false, prerelease: false } },
  };
  return {
    event_name: event,
    event: { repository, sender, ...(events[event === "pull_request_target" ? "pull_request" : event] ?? {}) },
    sha: code.sha,
    ref: pull ? "refs/pull/0/merge" : ref,
    ref_name: pull ? "0/merge" : code.branch,
    ref_type: "branch",
    ref_protected: false,
    head_ref: pull ? code.branch : "",
    base_ref: pull ? code.main : "",
    repository: code.repo,
    repository_owner: owner,
    actor: owner,
    triggering_actor: owner,
    workflow: row.name,
    workflow_ref: `${code.repo}/${FOLDER}/${row.file}@${ref}`,
    run_id: String(row.number),
    run_number: String(row.number),
    run_attempt: "1",
    server_url: "https://github.com",
    api_url: "https://api.github.com",
    graphql_url: "https://api.github.com/graphql",
    token: "",
  };
}
