import { readYaml, type Yaml } from "../lib/yaml.ts";
import type { FlowInput, Workflow } from "../../../shared/workflows.ts";
import { asText, isMap, type Value } from "./expr.ts";

export type Map = { [key: string]: Value };

/** The file says something this app can't follow. In words for the user. */
export class WorkflowError extends Error {}

/** Only what has no quotes is a number or yes and no: "3.10" stays what it is. */
const plainAs = (text: string): Yaml => {
  const value = text === "" || text === "~" || text === "null" ? null : /^(true|false)$/i.test(text) ? text.toLowerCase() === "true" : /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) ? Number(text) : text;
  return value as unknown as Yaml;
};

export function parse(text: string): Map {
  let all: Value;
  try {
    all = readYaml(text, plainAs) as Value;
  } catch (err) {
    throw new WorkflowError(err instanceof Error ? err.message : "It can’t be read.");
  }
  if (!isMap(all) || !isMap(all.jobs) || Object.keys(all.jobs).length === 0) throw new WorkflowError("There are no jobs in it.");
  for (const [id, job] of Object.entries(all.jobs)) if (!isMap(job)) throw new WorkflowError(`The job “${id}” is empty.`);
  return all;
}

export const mapOf = (v: Value | undefined): Map => (isMap(v) ? v : {});
export const listOf = (v: Value | undefined): Value[] => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);
export const jobsOf = (flow: Map): [string, Map][] => Object.entries(mapOf(flow.jobs)).map(([id, job]) => [id, mapOf(job)]);

/** What can be played here, the most usual first. */
const EVENTS = ["push", "pull_request", "workflow_dispatch", "schedule", "release", "pull_request_target", "merge_group", "repository_dispatch"];
export function eventsOf(flow: Map): string[] {
  const all = isMap(flow.on) ? Object.keys(flow.on) : listOf(flow.on).map(asText);
  return EVENTS.filter((e) => all.includes(e));
}

export function inputsOf(flow: Map, event = "workflow_dispatch"): FlowInput[] {
  return Object.entries(mapOf(mapOf(mapOf(flow.on)[event]).inputs)).map(([name, given]) => {
    const i = mapOf(given);
    const type = asText(i.type);
    return { name, about: asText(i.description), kind: type === "boolean" ? "yes_no" : type === "choice" ? "pick" : type === "number" ? "number" : "text", options: listOf(i.options).map(asText), usual: asText(i.default) || (type === "boolean" ? "false" : type === "choice" ? asText(listOf(i.options)[0]) : ""), needed: i.required === true };
  });
}

/** Why a job can't run on this computer; null = it can. `runsOn` with everything filled in. */
export function notHere(job: Map, runsOn: Value): string | null {
  const labels = (isMap(runsOn) ? listOf(runsOn.labels) : listOf(runsOn)).map((l) => asText(l).toLowerCase());
  if (labels.some((l) => l.includes("windows"))) return "It is made for Windows.";
  if (job.container) return "It wants a container of its own.";
  if (Object.keys(mapOf(job.services)).length > 0) return `It wants ${Object.keys(mapOf(job.services)).join(" and ")} in a container beside it.`;
  return null;
}

/** For the page, before anything is run. */
export function aboutFile(file: string, text: string): Omit<Workflow, "auto" | "last"> {
  const empty = { file, name: file.replace(/\.ya?ml$/, ""), events: [], inputs: [], jobs: [], keys: [] };
  try {
    const flow = parse(text);
    const keys = [...new Set([...text.matchAll(/\bsecrets\.([A-Za-z_]\w*)/g)].map((m) => m[1]!))].filter((k) => k.toUpperCase() !== "GITHUB_TOKEN");
    return {
      ...empty,
      name: asText(flow.name) || empty.name,
      events: eventsOf(flow),
      inputs: inputsOf(flow),
      keys,
      jobs: jobsOf(flow).map(([id, job]) => ({ id, name: asText(job.name).includes("${{") || !job.name ? id : asText(job.name), needs: listOf(job.needs).map(asText), notHere: notHere(job, job["runs-on"] ?? null) })),
      problem: null,
    };
  } catch (err) {
    if (!(err instanceof WorkflowError)) throw err;
    return { ...empty, problem: err.message };
  }
}

/** Every combination of a matrix, with what `include` adds and without what `exclude` takes out. No matrix = one. */
export function combinations(matrix: Value): Map[] {
  if (!isMap(matrix)) return [{}];
  const { include, exclude, ...axes } = matrix;
  const names = Object.keys(axes);
  let all: Map[] = names.length === 0 ? [] : [{}];
  for (const name of names) all = all.flatMap((c) => listOf(axes[name]).map((v) => ({ ...c, [name]: v })));
  const alike = (a: Value | undefined, b: Value | undefined) => JSON.stringify(a) === JSON.stringify(b);
  all = all.filter((c) => !listOf(exclude).some((e) => Object.entries(mapOf(e)).every(([k, v]) => alike(c[k], v))));
  const first = all.map((c) => ({ ...c }));
  const added: Map[] = [];
  for (const given of listOf(include)) {
    const extra = mapOf(given);
    const fits = first.flatMap((c, i) => (Object.entries(extra).every(([k, v]) => !names.includes(k) || alike(c[k], v)) ? [i] : []));
    if (fits.length === 0) added.push({ ...extra });
    else for (const i of fits) Object.assign(all[i]!, extra);
  }
  const out = [...all, ...added];
  if (out.length > 256) throw new WorkflowError("Its matrix makes more than 256 jobs.");
  return out;
}
/** "2, ubuntu-latest" */
export const comboText = (c: Map): string => Object.values(c).filter((v) => v !== null && typeof v !== "object").map(asText).join(", ");
