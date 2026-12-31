import { dirname, isAbsolute, join, relative } from "node:path";
import type { Problem, Span } from "../../../shared/language.ts";
import { runFenced, type Where } from "./fenced.ts";

interface Spot {
  row: number;
  column: number;
}
export interface RuffFound {
  code: string | null;
  message: string;
  url?: string | null;
  filename: string;
  location: Spot;
  end_location: Spot;
  fix: { applicability: string; message: string | null; edits: { content: string; location: Spot; end_location: Spot }[] } | null;
}
export const spotSpan = (a: Spot, b: Spot): Span => [a.row, a.column, b.row, b.column];

const read = (stdout: string): RuffFound[] => JSON.parse(stdout) as RuffFound[];
const problem = (code: number | null, stderr: string) => new Error(code === null ? "It took too long." : stderr.trim().slice(0, 2000) || "Ruff stopped without saying why.");

export async function ruffText(where: Where, ruff: string, path: string, text: string): Promise<RuffFound[]> {
  const full = join(where.root, path);
  const r = await runFenced(where, ruff, ["check", "--no-cache", "--force-exclude", "--output-format", "json", "--stdin-filename", full, "-"], { cwd: dirname(full), input: text, timeoutMs: 20_000 });
  if (r.code !== 0 && r.code !== 1) throw problem(r.code, r.stderr);
  return r.stdout.trim() === "" ? [] : read(r.stdout);
}

/** The text as Ruff would have it. `only` = just these rules. */
export async function ruffFix(where: Where, ruff: string, path: string, text: string, only?: string): Promise<string> {
  const full = join(where.root, path);
  const r = await runFenced(where, ruff, ["check", "--no-cache", "--force-exclude", "--fix", "--exit-zero", "--quiet", ...(only ? ["--select", only] : []), "--stdin-filename", full, "-"], { cwd: dirname(full), input: text, timeoutMs: 20_000 });
  if (r.code !== 0) throw problem(r.code, r.stderr);
  return r.stdout;
}
export async function ruffFormat(where: Where, ruff: string, path: string, text: string): Promise<string> {
  const full = join(where.root, path);
  const r = await runFenced(where, ruff, ["format", "--no-cache", "--force-exclude", "--stdin-filename", full, "-"], { cwd: dirname(full), input: text, timeoutMs: 20_000 });
  if (r.code !== 0) throw problem(r.code, r.stderr);
  return r.stdout;
}
export async function ruffFiles(where: Where, ruff: string, files: readonly string[], signal?: AbortSignal): Promise<RuffFound[]> {
  const r = await runFenced(where, ruff, ["check", "--no-cache", "--force-exclude", "--output-format", "json", "--", ...files], { timeoutMs: 180_000, signal });
  if (r.code !== 0 && r.code !== 1) throw problem(r.code, r.stderr);
  return r.stdout.trim() === "" ? [] : read(r.stdout);
}

export function ruffProblem(root: string, f: RuffFound): Problem {
  const unused = f.code === "F401" || f.code === "F841";
  return { path: isAbsolute(f.filename) ? relative(root, f.filename) : f.filename, at: spotSpan(f.location, f.end_location), level: f.code === null || /^(E9|F(63|7|82))/.test(f.code) ? "error" : "warning", from: "Ruff", rule: f.code, link: f.url ?? null, text: f.message, fixable: f.fix !== null, ...(unused ? { faded: "unused" as const } : {}) };
}
