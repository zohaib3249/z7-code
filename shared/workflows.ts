/** The workflows of a repo (`.github/workflows`), run by the app itself on this computer. */

/** `partly` = all that ran went well, but a part can't run here. */
export type FlowState = "waiting" | "running" | "passed" | "partly" | "failed" | "stopped" | "skipped" | "not_here";

export interface FlowInput {
  name: string;
  about: string;
  kind: "text" | "yes_no" | "pick" | "number";
  options: string[];
  usual: string;
  needed: boolean;
}

export interface Workflow {
  /** "ci.yml", in `.github/workflows`. */
  file: string;
  name: string;
  /** What starts it on GitHub, those that can be played here. */
  events: string[];
  /** Asked for when it is started by hand. */
  inputs: FlowInput[];
  jobs: { id: string; name: string; needs: string[]; /** Why it can't run here. */ notHere: string | null; /** Images it gets beside it, like a database. */ wants: string[]; /** It would run with Docker, which is not running or not there. */ docker: "off" | "missing" | null }[];
  /** Keys it reads that are never given here. */
  keys: string[];
  /** The file can't be read. */
  problem: string | null;
  /** Runs by itself after each commit on this computer. */
  auto: boolean;
  last: { id: string; state: FlowState } | null;
}

/** Where the code comes from. With a folder it is the code as it is there now, else the last commit. */
export interface FlowPlace {
  branch: string;
  folder: "own" | "copy" | null;
  /** Files there that are in no commit. */
  unsaved: number;
}

export interface FlowStep {
  name: string;
  state: FlowState;
  /** Why it was not run, or that it may fail. */
  note: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface FlowJob {
  /** Its own within the run: "test", "test 2", "build / test". */
  key: string;
  name: string;
  state: FlowState;
  note: string | null;
  needs: string[];
  steps: FlowStep[];
  startedAt: string | null;
  endedAt: string | null;
}

export interface FlowRunRow {
  id: string;
  number: number;
  projectId: string;
  file: string;
  name: string;
  event: string;
  branch: string;
  sha: string;
  /** The first line of the commit. */
  title: string;
  /** Files it ran with that are in no commit. */
  unsaved: number;
  by: "you" | "auto" | "agent";
  state: FlowState;
  /** Why nothing of it ran, or what is to be known. */
  note: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface FlowRun extends FlowRunRow {
  jobs: FlowJob[];
  /** What it kept with upload-artifact. */
  /** What it kept with upload-artifact. `shows` = files in it that the app can show, the page to open first at the top. */
  files: { name: string; bytes: number; shows: string[] }[];
  /** The folder they are in. */
  folder: string;
  /** What steps wrote for the page of the run, as Markdown. */
  summary: string;
}

export interface FlowLine {
  /** The place of its step in the job. */
  step: number;
  kind: "out" | "command" | "group" | "end" | "error" | "warning" | "notice";
  text: string;
}

export interface FlowStart {
  projectId: string;
  files: string[];
  branch: string;
  /** Null = what fits each one best. */
  event: string | null;
  inputs: Record<string, string>;
  /** Folders of the environments it starts with. Left out or null = what the branch's folder has installed; empty = none. */
  envs?: string[] | null;
}

/** A Python or Node environment in a folder of the repo, to start a run with. */
export interface FlowEnv {
  /** Its folder. */
  path: string;
  kind: "python" | "node";
  /** Where it is in its folder: "ecom-be/.venv". */
  name: string;
  /** "Python 3.12", "Node packages". */
  label: string;
  /** Whose folder: "branch main", "the repo's folder". */
  where: string;
  /** A Python or Node installed on this computer, not a folder: `path` is the program. The run uses it in place of the one the workflow asks for. */
  installed?: true;
}

/**
 * Another repo next to this chat's own, with full workflows of its own: a submodule of it, or the repo linked to it under
 * Settings › Code links. `key` stands in for the projectId in every other workflows method.
 */
export interface RelatedFlows {
  key: string;
  /** The submodule's path in the repo, or the linked repo's folder name. */
  label: string;
  relation: "submodule" | "link";
}

/** The projectId of a repo beside a project: "<projectId>#sub:<path>" or "<projectId>#link:<folder>". */
export const relatedKey = (projectId: string, repo: string): string => (repo === "" ? projectId : `${projectId}#${repo}`);
/** The project, and which repo of it; "" = the project's own. */
export function splitKey(key: string): { projectId: string; repo: string } {
  const at = key.indexOf("#");
  return at < 0 ? { projectId: key, repo: "" } : { projectId: key.slice(0, at), repo: key.slice(at + 1) };
}

export interface WorkflowMethods {
  /** `branch` = only that one, with the files of the folder it is worked on in. For a repo beside the project, the chat's branch of the project: its place is the branch that repo is on in that copy. */
  "workflows.get": { params: { projectId: string; branch?: string }; result: { workflows: Workflow[]; places: FlowPlace[] } };
  /** The repos next to the chat's own that have workflows: its submodules, and the repo linked to it in Settings. */
  "workflows.related": { params: { projectId: string }; result: { related: RelatedFlows[] } };
  "workflows.runs": { params: { projectId: string; file?: string; branch?: string }; result: { runs: FlowRunRow[]; more: number } };
  "workflows.run": { params: { id: string }; result: FlowRun };
  /** `from` = the `next` of the answer before; 0 = from the start. */
  "workflows.log": { params: { id: string; job: string; from: number }; result: { lines: FlowLine[]; next: number } };
  "workflows.start": { params: FlowStart & { commandId: string }; result: { ids: string[] } };
  /** The environments a run of this branch can start with. `usual` = those it starts with when none are picked. */
  "workflows.envs": { params: { projectId: string; branch: string }; result: { envs: FlowEnv[]; usual: string[] } };
  /** The same once more, with the code as it is now. */
  "workflows.again": { params: { id: string; commandId: string }; result: { id: string } };
  "workflows.stop": { params: { id: string }; result: Record<string, never> };
  /** A run that is over, with its logs and the files it kept. */
  "workflows.remove": { params: { id: string }; result: Record<string, never> };
  /** One thing a run kept. */
  "workflows.removeKept": { params: { id: string; name: string }; result: Record<string, never> };
  /** Every run of the repo that is over. */
  "workflows.clear": { params: { projectId: string }; result: { removed: number } };
  "workflows.auto": { params: { projectId: string; file: string; on: boolean }; result: Record<string, never> };
}

/** Of what a run kept: the kinds the app shows by themselves. */
export const REPORT_KINDS = { html: "page", htm: "page", json: "data", md: "text", markdown: "text", txt: "text", log: "text", csv: "text", xml: "text", svg: "picture", png: "picture", jpg: "picture", jpeg: "picture", gif: "picture", webp: "picture" } as const;
export type ReportKind = (typeof REPORT_KINDS)[keyof typeof REPORT_KINDS];
export const reportKind = (path: string): ReportKind | null => REPORT_KINDS[(path.split(".").pop() ?? "").toLowerCase() as keyof typeof REPORT_KINDS] ?? null;
/** Where a file of a run's report is; its page loads what it links to from beside it. */
export const reportHref = (run: string, name: string, path: string): string => `/api/workflow-report/${encodeURIComponent(run)}/${encodeURIComponent(name)}/${path.split("/").map(encodeURIComponent).join("/")}`;
