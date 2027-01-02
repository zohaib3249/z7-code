import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type FlowJob, type FlowPlace, type FlowRun, type FlowRunRow, type FlowStart, type FlowState, type RelatedFlows, relatedKey, reportKind, splitKey, type Workflow, type WorkflowMethods } from "../../../shared/workflows.ts";
import type { ChatStore } from "../chats/store.ts";
import { pickedFor, repoRoot } from "../codemap/links.ts";
import { submodulesOf } from "../git/inner.ts";
import type { Changes } from "../lib/changes.ts";
import { cloneAt } from "../lib/clone.ts";
import { AppError } from "../lib/errors.ts";
import { lockProblem } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import { checkoutIn, type Code, deepen, folderOf, getCode, envsOf, headsOf, placesOf, readIn, unsavedIn } from "./code.ts";
import type { Value } from "./expr.ts";
import { runGraph, stateOf } from "./graph.ts";
import { wordsOf } from "./job.ts";
import { JobLog, readLog } from "./log.ts";
import { type Containers, noServices, sweep } from "./services.ts";
import { aboutFile, eventsOf, inputsOf, parse, WorkflowError } from "./read.ts";
import { system } from "../system/index.ts";
import { gitBash, NO_GIT_BASH } from "./versions.ts";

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

interface Row {
  id: string; number: number; project_id: string; repo: string; file: string; name: string; event: string; inputs_json: string; envs_json: string | null; branch: string; sha: string; title: string; unsaved: number;
  by_whom: FlowRunRow["by"]; state: FlowState; note: string | null; jobs_json: string; summary: string; created_at: string; started_at: string | null; ended_at: string | null;
}
const rowOf = (r: Row): FlowRunRow => ({ id: r.id, number: r.number, projectId: relatedKey(r.project_id, r.repo), file: r.file, name: r.name, event: r.event, branch: r.branch, sha: r.sha, title: r.title, unsaved: r.unsaved, by: r.by_whom, state: r.state, note: r.note, createdAt: r.created_at, startedAt: r.started_at, endedAt: r.ended_at });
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

  /**
   * Which repo a key stands for: a project's own, a submodule in it, or the repo linked to it. `top` = the folder of that repo as
   * the user has it; null = it is no repo (any more).
   */
  private spot(key: string): { projectId: string; repo: string; top: string | null; projectTop: string | null; sub: string | null; rootPath: string } {
    const { projectId, repo } = splitKey(key);
    const project = this.deps.store.listProjects().find((p) => p.id === projectId);
    if (!project) throw new AppError("not_found", "This repo is not open any more. Pick another one.");
    const projectTop = cloneAt(project.rootPath)?.top ?? null;
    if (repo === "") return { projectId, repo, top: projectTop, projectTop, sub: null, rootPath: project.rootPath };
    if (repo.startsWith("sub:")) {
      const sub = repo.slice(4);
      if (sub === "" || isAbsolute(sub) || sub.split(/[\\/]/).includes("..")) throw new AppError("not_found", "This submodule is not in the repo any more. Open the workflows again.");
      return { projectId, repo, top: projectTop === null ? null : ownTop(join(projectTop, sub)), projectTop, sub, rootPath: project.rootPath };
    }
    if (repo.startsWith("link:")) {
      const picked = projectTop === null ? null : this.linkOf(project.rootPath, projectTop);
      if (picked === null || repoRoot(picked) !== repo.slice(5)) throw new AppError("not_found", "This repo is not linked any more. Link it again under Settings › Code links, then open the workflows again.");
      return { projectId, repo, top: cloneAt(picked)?.top ?? null, projectTop, sub: null, rootPath: project.rootPath };
    }
    throw new AppError("not_found", "This repo is not open any more. Pick another one.");
  }
  private top = (key: string): string | null => this.spot(key).top;
  /** The folder linked to this repo under Settings › Code links. */
  private linkOf(rootPath: string, projectTop: string): string | null {
    const links = this.deps.codeLinks?.() ?? [];
    const picked = pickedFor(links, rootPath) ?? pickedFor(links, projectTop);
    return picked !== null && existsSync(picked) ? picked : null;
  }
  private filesOf(top: string): string[] {
    try {
      return readdirSync(join(top, FOLDER)).filter((f) => /\.ya?ml$/.test(f)).sort();
    } catch {
      return [];
    }
  }

  /** `branch` = as it is there, with the files of the folder it is worked on in. */
  /** The environments a run of this branch can start with. */
  async envs(projectId: string, branch: string): Promise<WorkflowMethods["workflows.envs"]["result"]> {
    const { top } = this.spot(projectId);
    return top === null ? { envs: [], usual: [] } : envsOf(top, branch);
  }

  async get(projectId: string, branch?: string): Promise<WorkflowMethods["workflows.get"]["result"]> {
    const spot = this.spot(projectId);
    const { top } = spot;
    if (top === null) return { workflows: [], places: [] };
    const auto = this.autoOf(spot);
    let [folder, on, places] = [top, branch, null as FlowPlace[] | null];
    if (spot.repo === "") folder = branch === undefined ? top : await folderOf(top, branch);
    else {
      // `branch` is the chat's branch of the project: it says which copy. The submodule in there is on a branch of its own.
      const there = spot.sub !== null && spot.projectTop !== null && branch !== undefined ? ownTop(join(await folderOf(spot.projectTop, branch), spot.sub)) : top;
      const name = there === null ? null : await checkoutIn(there);
      [folder, on, places] = there === null || name === null ? [top, undefined, []] : [there, name, [{ branch: name, folder: there === top ? "own" : "copy", unsaved: (await unsavedIn(there)).length }]];
    }
    const last = new Map((this.deps.db.prepare("SELECT file, id, state, max(created_at) FROM workflow_runs WHERE project_id = ? AND repo = ? AND (? IS NULL OR branch = ?) GROUP BY file").all(spot.projectId, spot.repo, on ?? null, on ?? null) as { file: string; id: string; state: FlowState }[]).map((r) => [r.file, { id: r.id, state: r.state }]));
    const workflows = this.filesOf(folder).map((file): Workflow => ({ ...aboutFile(file, readIn(folder, join(FOLDER, file)) ?? ""), auto: auto.has(file), last: last.get(file) ?? null }));
    for (const j of workflows.flatMap((w) => w.jobs)) {
      if (j.notHere !== null) continue;
      const no = await noServices(j.wants.map((image) => ({ image })), this.deps.docker);
      if (no) [j.notHere, j.docker] = [no.why, no.docker];
    }
    return { workflows, places: places ?? (await placesOf(top, branch)) };
  }

  /** The repos beside a project that have workflows: its submodules, and the repo linked to it under Settings › Code links. */
  async related(projectId: string): Promise<WorkflowMethods["workflows.related"]["result"]> {
    const { projectTop: top, repo, rootPath } = this.spot(projectId);
    if (top === null || repo !== "") return { related: [] };
    const out: RelatedFlows[] = [];
    for (const path of await submodulesOf(top)) {
      const sub = ownTop(join(top, path));
      if (sub !== null && this.filesOf(sub).length > 0) out.push({ key: relatedKey(projectId, `sub:${path}`), label: path, relation: "submodule" });
    }
    const picked = this.linkOf(rootPath, top);
    const linked = picked === null ? null : (cloneAt(picked)?.top ?? null);
    if (picked !== null && linked !== null && repoRoot(linked) !== repoRoot(top) && this.filesOf(linked).length > 0) {
      const root = repoRoot(picked);
      out.push({ key: relatedKey(projectId, `link:${root}`), label: this.deps.store.listProjects().find((p) => p.rootPath === root)?.title ?? basename(root), relation: "link" });
    }
    return { related: out };
  }

  runs(projectId: string, { file, branch }: { file?: string | undefined; branch?: string | undefined } = {}): WorkflowMethods["workflows.runs"]["result"] {
    const { projectId: project, repo } = splitKey(projectId);
    const of = "FROM workflow_runs WHERE project_id = ? AND repo = ? AND (? IS NULL OR file = ?) AND (? IS NULL OR branch = ?)";
    const which = [project, repo, file ?? null, file ?? null, branch ?? null, branch ?? null];
    // Without the jobs, which are most of a row.
    const rows = this.deps.db.prepare(`SELECT id, number, project_id, repo, file, name, event, branch, sha, title, unsaved, by_whom, state, note, created_at, started_at, ended_at ${of} ORDER BY created_at DESC, number DESC LIMIT ${SHOWN}`).all(...which) as unknown as Row[];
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
    const files = existsSync(folder) ? readdirSync(folder).map((name) => ({ name, bytes: sizeOf(join(folder, name)), shows: showsIn(join(folder, name)) })) : [];
    return { ...rowOf(row), jobs: live?.rows ?? (JSON.parse(row.jobs_json) as FlowJob[]), files, folder, summary: live?.summary ?? row.summary };
  }

  /** A file of something it kept, to show. Null = there is no such file, or it is not inside. */
  reportFile(id: string, name: string, path: string): string | null {
    const folder = this.kept(id, name);
    if (folder === null || path === "" || path.split("/").some((p) => p === ".." || p === "")) return null;
    const file = join(folder, path);
    try {
      const real = realpathSync(file);
      return real.startsWith(realpathSync(folder) + sep) && statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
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
    const { projectId: project, repo } = splitKey(projectId);
    const row = this.deps.db.prepare("SELECT * FROM workflow_runs WHERE project_id = ? AND repo = ? AND number = ?").get(project, repo, number) as unknown as Row | undefined;
    return row ? rowOf(row) : null;
  }
  /** Where a run that is not over works: each job in a folder of its own there, with the code its steps change and the files they write. Null = it is over. */
  liveFolder(id: string): string | null {
    return this.going.has(id) ? workOf(id) : null;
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

  private autoOf = ({ projectId, repo }: { projectId: string; repo: string }) => new Set((this.deps.db.prepare("SELECT file FROM workflow_auto WHERE project_id = ? AND repo = ?").all(projectId, repo) as { file: string }[]).map((r) => r.file));
  setAuto(key: string, file: string, on: boolean): void {
    const { projectId, repo, top } = this.spot(key);
    if (on && (top === null || !this.filesOf(top).includes(file))) throw new AppError("not_found", `The workflow “${file}” is not there any more.`);
    this.deps.db.prepare(on ? "INSERT OR IGNORE INTO workflow_auto (project_id, repo, file) VALUES (?, ?, ?)" : "DELETE FROM workflow_auto WHERE project_id = ? AND repo = ? AND file = ?").run(projectId, repo, file);
    this.known.delete(key);
    if (on) void this.look();
    this.tell();
  }

  /** Is there a commit that was not there before? Those that are there when it is switched on don't count. */
  private async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      const repos = this.deps.db.prepare("SELECT DISTINCT project_id AS id, repo FROM workflow_auto").all() as { id: string; repo: string }[];
      const open = new Set(this.deps.store.listProjects().map((p) => p.id));
      for (const { id, repo } of repos) {
        const projectId = relatedKey(id, repo);
        let top: string | null = null;
        try {
          top = open.has(id) ? this.top(projectId) : null;
        } catch {
          // A submodule or link that is gone: nothing to look at.
        }
        if (top === null) continue;
        const heads = await headsOf(top);
        const before = this.known.get(projectId);
        this.known.set(projectId, new Set([...(before ?? []), ...[...heads.values()].map((h) => h.sha)]));
        if (before === undefined) continue;
        for (const [branch, { sha, at }] of heads) {
          if (before.has(sha) || Date.now() - at > FRESH_MS) continue;
          before.add(sha);
          const wanted = this.autoOf({ projectId: id, repo });
          const here = this.filesOf(top).filter((f) => wanted.has(f));
          for (const r of this.deps.db.prepare(`SELECT id, file FROM workflow_runs WHERE project_id = ? AND repo = ? AND branch = ? AND by_whom = 'auto' AND state IN ${OPEN}`).all(id, repo, branch) as { id: string; file: string }[]) if (here.includes(r.file)) this.stopRun(r.id, "Stopped, as there is a newer commit.");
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
  async begin({ projectId, files, branch, event, inputs, envs = null }: FlowStart, by: FlowRunRow["by"], commandId: string = randomUUID()): Promise<string[]> {
    const { db } = this.deps;
    const problem = lockProblem("The workflow", true);
    if (problem) throw new AppError("conflict", problem);
    const { projectId: project, repo, top } = this.spot(projectId);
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
      const { n } = db.prepare("SELECT coalesce(max(number), 0) + 1 AS n FROM workflow_runs WHERE project_id = ? AND repo = ?").get(project, repo) as { n: number };
      db.prepare("INSERT INTO workflow_runs (id, number, project_id, repo, file, name, event, inputs_json, envs_json, branch, by_whom, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)").run(p.id, n, project, repo, p.file, p.name, p.event, JSON.stringify(inputs), envs === null ? null : JSON.stringify(envs), branch, by, now());
      const live = { stop: new AbortController(), rows: [] as FlowJob[], summary: "", done: Promise.resolve() };
      this.going.set(p.id, live);
      live.done = this.go(top, this.row(p.id), live).finally(() => (this.going.delete(p.id), this.tell()));
    }
    this.tidy(project, repo);
    this.tell();
    return plans.map((p) => p.id);
  }

  async again(id: string, commandId: string): Promise<string> {
    const r = this.row(id);
    return (await this.begin({ projectId: relatedKey(r.project_id, r.repo), files: [r.file], branch: r.branch, event: r.event, inputs: JSON.parse(r.inputs_json) as Record<string, string>, envs: r.envs_json === null ? null : (JSON.parse(r.envs_json) as string[]) }, "you", commandId))[0]!;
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
      if (!system.places.runsShebang && gitBash() === null) throw new WorkflowError(NO_GIT_BASH);
      const code = await getCode(top, join(work, "code"), { branch: row.branch, asCommitted: row.by_whom === "auto", signal, envs: row.envs_json === null ? null : (JSON.parse(row.envs_json) as string[]) });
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
      for (const [name, script] of Object.entries(system.places.standIns())) writeFileSync(join(standIns, name), `${START_TEXT}${script}\n`, { mode: 0o755 });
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
      // What went wrong, at the top of the run: the first job that says so.
      const why = state === "failed" || state === "partly" ? live.rows.find((j) => j.state === "failed" && j.note) : undefined;
      if (why) note = `${why.name}: ${why.note}`;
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

  /** Gone with its logs and the files it kept. One that runs is stopped first by the user. */
  remove(id: string): void {
    const row = this.row(id);
    if (isOpen(row.state) || this.going.has(id)) throw new AppError("conflict", "This run is still going. Stop it first, then delete it.");
    rmSync(this.folder(id), { recursive: true, force: true, maxRetries: 3 });
    this.deps.db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(id);
    this.tell();
  }

  /** One thing a run kept, gone from this computer. */
  removeKept(id: string, name: string): void {
    const folder = this.kept(id, name);
    if (folder === null) throw new AppError("not_found", "These files are not kept any more.");
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    this.tell();
  }

  /** Every run of this repo that is over, with its logs and files. Those that go on stay. Resolves to how many went. */
  clear(key: string): number {
    const { projectId, repo } = this.spot(key);
    const over = this.deps.db.prepare(`SELECT id FROM workflow_runs WHERE project_id = ? AND repo = ? AND state NOT IN ${OPEN}`).all(projectId, repo) as { id: string }[];
    for (const { id } of over) {
      if (this.going.has(id)) continue;
      rmSync(this.folder(id), { recursive: true, force: true, maxRetries: 3 });
      this.deps.db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(id);
    }
    this.tell();
    return over.length;
  }

  private tidy(projectId: string, repo: string): void {
    const old = this.deps.db.prepare(`SELECT id FROM workflow_runs WHERE project_id = ? AND repo = ? AND state NOT IN ${OPEN} ORDER BY created_at DESC LIMIT -1 OFFSET ?`).all(projectId, repo, KEEP) as { id: string }[];
    for (const { id } of old) {
      rmSync(this.folder(id), { recursive: true, force: true });
      this.deps.db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(id);
    }
  }
}

const isOpen = (s: FlowState) => s === "waiting" || s === "running";
/** The folder when it is a repo of its own, not only a folder in another one. */
function ownTop(folder: string): string | null {
  const top = cloneAt(folder)?.top ?? null;
  return top !== null && top === realPath(folder) ? top : null;
}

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

/** Files the app can show of one thing a run kept, at most a few levels down: index.html first, then pages, then the rest. */
function showsIn(top: string): string[] {
  const found: string[] = [];
  const look = (dir: string, at: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (found.length >= 200) return;
      const path = at === "" ? name : `${at}/${name}`;
      const stat = lstatSync(join(dir, name), { throwIfNoEntry: false });
      if (stat?.isDirectory() && depth < 3 && !name.startsWith(".") && name !== "node_modules") look(join(dir, name), path, depth + 1);
      else if (stat?.isFile() && reportKind(name) !== null) found.push(path);
    }
  };
  if (lstatSync(top, { throwIfNoEntry: false })?.isDirectory()) look(top, "", 0);
  const rank = (p: string) => (p === "index.html" ? 0 : reportKind(p) === "page" ? 1 + p.split("/").length : 10 + p.split("/").length);
  return found.sort((a, b) => rank(a) - rank(b)).slice(0, 40);
}
