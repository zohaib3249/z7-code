import { flowWords } from "../../../shared/flowWords.ts";
import type { FlowRun, FlowRunRow } from "../../../shared/workflows.ts";
import { AppError } from "../lib/errors.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { type OwnTool, OwnToolError } from "../tools/ownServer.ts";
import type { Workflows } from "./workflows.ts";

export const WORKFLOWS = `mcp__${USER_SERVER}__workflows`;
export const WORKFLOWS_LINE = `${WORKFLOWS}: run this repo's own checks (.github/workflows) here, on this chat's code as it is now, and read what failed. Before you say that a change is done, run the one that tests it.`;

const WAIT_MS = 4 * 60_000;
const TAIL = 60;
const LONG_TAIL = 400;
const HOW = `Runs the workflows of this repo on this computer, in a copy of this chat's folder with what is not committed. Nothing is pushed, published or deployed, and your folder is not touched. The user sees each run in the tab Workflows beside this chat.
- Nothing at all: the list, and the last runs, also those of the repos beside this one (submodules, the linked repo).
- \`repo\`: with any of these, a repo beside this one by the name in the list; left out = this repo.
- \`envs: true\` alone: what a run can start with: the Pythons and Nodes of this computer, and the venvs and node_modules in the repo's folders, each with its path.
- \`run\`: file names of the list. It waits up to 4 minutes and says how it went, with the end of what failed. With \`envs\` (paths from that list) it starts with those: a picked Python or Node is used by the setup steps and by a plain python or node; a picked venv or node_modules is copied in at its place. Left out = what the branch's folder has installed; [] = nothing.
- \`result\`: the number of a run: how it stands now; waits when it is not over. With \`job\` more of what that job wrote. While it runs it names the folder it works in: files its steps write (logs of a test run, reports) can be read there with your file tools, also when its steps print nothing.
- \`stop\`: the number of a run.
A database and the like that a job wants beside it (\`services:\`) comes from Docker, new and empty for each run. Is Docker off, ask the user to start it.
"not here" = it can't run on this computer, and says why: no fault of the code.
A job that passes the workflow's timeout-minutes is ended, as on GitHub: raise it in the workflow when the work needs longer.
To show results to the user in the app (a test report, coverage, a table), add no new syntax: have a step write a folder with an index.html (its CSS, JS and pictures beside it, the data inside the page, as it can't load more at runtime), or JSON, Markdown, text, CSV or pictures, and keep it with the usual step \`uses: actions/upload-artifact@v4\` with \`name:\` and \`path:\` (use \`if: always()\` so a failed run keeps it too). The user opens it in the run under "Files it kept", and the same workflow works on GitHub as it is.`;

export function workflowsTool(flows: Workflows, { projectId: own, branch: ownBranch }: { projectId: string; branch(): Promise<string | null> }): OwnTool {
  /** The repo asked for: this one, or one beside it by its name. */
  const pick = async (repo: unknown): Promise<string> => {
    if (typeof repo !== "string" || repo.trim() === "") return own;
    const { related } = await flows.related(own);
    const found = related.find((r) => r.label === repo.trim() || r.label.endsWith(`/${repo.trim()}`));
    if (!found) throw new OwnToolError(`There is no repo “${repo}” with workflows beside this one.${related.length > 0 ? ` There are: ${related.map((r) => r.label).join(", ")}.` : ""}`);
    return found.key;
  };
  /** A submodule or the linked repo is on a branch of its own. */
  const branchOf = async (projectId: string): Promise<string | null> => {
    if (projectId === own) return ownBranch();
    const { places } = await flows.get(projectId);
    return (places.find((p) => p.folder === "own") ?? places[0])?.branch ?? null;
  };
  const byNumber = (projectId: string, n: number): FlowRunRow => {
    const found = flows.numbered(projectId, n);
    if (!found) throw new OwnToolError(`There is no run ${n}.`);
    return found;
  };
  const line = (r: FlowRunRow) => `${r.number}. ${r.name} (${r.file}) on ${r.branch}: ${flowWords(r.state)}${r.note ? `. ${r.note}` : ""}`;
  const told = (r: FlowRun, more?: string): string => {
    const jobs = r.jobs.map((j) => {
      const bad = j.steps.findIndex((s) => s.state === "failed" && !s.note?.includes("lets this step fail"));
      const wanted = more !== undefined && (j.key === more || j.name === more);
      const lines = wanted || (j.state === "failed" && bad >= 0) ? flows.tail(r.id, j.key, wanted ? null : bad, wanted ? LONG_TAIL : TAIL) : [];
      const left = j.steps.filter((s) => s.state === "not_here").map((s) => s.name);
      return `- ${j.name}: ${flowWords(j.state)}${j.note ? `. ${j.note}` : ""}${bad >= 0 ? `. Step “${j.steps[bad]!.name}”: ${j.steps[bad]!.note ?? "failed"}` : ""}${left.length > 0 ? `. Left out here: ${left.join(", ")}` : ""}${lines.length > 0 ? `\n\`\`\`\n${lines.join("\n")}\n\`\`\`` : ""}`;
    });
    const live = flows.liveFolder(r.id);
    return `${line(r)}\n${jobs.join("\n")}${live ? `\nIt works in ${live} (a folder for each job, with the repo's code in it): read what its steps write there.` : ""}${r.files.length > 0 ? `\nKept files: ${r.files.map((f) => (f.shows.length > 0 ? `${f.name} (the user can open ${f.shows[0]} in the run)` : f.name)).join(", ")} in ${r.folder}` : ""}`;
  };
  return {
    name: "workflows",
    about: HOW,
    takes: {},
    shape: {
      type: "object",
      properties: {
        repo: { type: "string", description: "A repo beside this one, by its name in the list; left out = this repo" },
        run: { type: "array", items: { type: "string" }, description: 'File names: ["ci.yml"]' },
        envs: { description: "true alone: list what a run can start with. With run: the paths it starts with ([] = nothing)", anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
        inputs: { type: "object", additionalProperties: { type: "string" }, description: "What the workflow asks for, when it asks" },
        result: { type: "number" },
        job: { type: "string", description: "With result: the name of a job" },
        stop: { type: "number" },
      },
    },
    run: async (raw) => {
      const g = raw as unknown as { repo?: unknown; run?: unknown; envs?: unknown; inputs?: Record<string, unknown>; result?: number; job?: string; stop?: number };
      try {
        const projectId = await pick(g.repo);
        const branch = () => branchOf(projectId);
        if (g.envs === true && g.run === undefined) {
          const on = await branch();
          if (on === null) throw new OwnToolError("This folder is on no branch.");
          const { envs, usual } = await flows.envs(projectId, on);
          if (envs.length === 0) return "Nothing is installed: no Python or Node on this computer, and no venv or node_modules in the repo's folders.";
          return `${envs.map((e) => `- ${e.path}: ${e.label}${e.installed ? "" : `, ${e.name} in ${e.where}`}${usual.includes(e.path) ? " (used when nothing is picked)" : ""}`).join("\n")}`;
        }
        if (typeof g.stop === "number") return flows.stopRun(byNumber(projectId, g.stop).id), `Run ${g.stop} is being stopped.`;
        if (typeof g.result === "number") {
          const { id } = byNumber(projectId, g.result);
          await flows.wait([id], WAIT_MS);
          return told(flows.run(id), g.job);
        }
        if (g.run !== undefined) {
          const files = (Array.isArray(g.run) ? g.run : [g.run]).map(String);
          const on = await branch();
          if (on === null) throw new OwnToolError("This folder is on no branch, so there is nothing to run them on.");
          const inputs = Object.fromEntries(Object.entries(g.inputs ?? {}).map(([k, v]) => [k, String(v)]));
          const envs = Array.isArray(g.envs) ? g.envs.map(String) : null;
          const ids = await flows.begin({ projectId, files, branch: on, event: Object.keys(inputs).length > 0 ? "workflow_dispatch" : null, inputs, envs }, "agent");
          await flows.wait(ids, WAIT_MS);
          return ids.map((id) => told(flows.run(id))).join("\n\n");
        }
        const { workflows } = await flows.get(projectId, (await branch()) ?? undefined);
        const { related } = projectId === own ? await flows.related(own) : { related: [] };
        const beside = related.length === 0 ? "" : `\n\nRepos beside this one with workflows (use \`repo\`): ${related.map((r) => `${r.label} (${r.relation === "submodule" ? "a submodule" : "the linked repo"})`).join(", ")}`;
        if (workflows.length === 0) return `This repo has no workflows.${beside}`;
        const list = workflows.map((w) => `- ${w.file} (${w.name}): ${w.problem ?? (w.events.length === 0 ? "only used by others" : w.jobs.map((j) => `${j.name}${j.notHere ? ` (not here: ${j.notHere})` : ""}`).join(", "))}${w.inputs.length > 0 ? `. Asks for: ${w.inputs.map((i) => `${i.name}${i.needed ? "" : "?"}${i.options.length > 0 ? ` (${i.options.join(" | ")})` : ""}`).join(", ")}` : ""}`);
        const last = flows.runs(projectId).runs.slice(0, 8).map(line);
        return `${list.join("\n")}\n\nLast runs:\n${last.join("\n") || "none"}${beside}`;
      } catch (err) {
        throw err instanceof AppError ? new OwnToolError(err.message) : err;
      }
    },
  };
}
