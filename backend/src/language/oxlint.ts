import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { Problem, Span } from "../../../shared/language.ts";
import { realPath } from "../lib/realPath.ts";
import { runFenced, type Where } from "./fenced.ts";

/** The program, and the project's own rules when it has some. */
export interface Ox {
  program: string;
  config: string | null;
}
interface Found {
  message: string;
  /** `eslint(no-debugger)`; text it can't read has none. */
  code?: string;
  severity: string;
  url?: string;
  filename: string;
  labels: { span: { offset: number; length: number } }[];
}

/** What nearly everybody agrees on, on top of what is plainly wrong. For projects that say nothing themselves. */
const USUAL = ["--react-plugin", "-W", "prefer-const", "-W", "no-var", "-W", "eqeqeq"];
const FEW = 800;
const rulesOf = ({ config }: Ox): string[] => (config === null ? USUAL : ["-c", config]);

function read(stdout: string, stderr: string, code: number | null): Found[] {
  if (code === null) throw new Error("It took too long.");
  const from = stdout.indexOf("{");
  if (from < 0) throw new Error(stderr.trim().slice(0, 2000) || stdout.trim().slice(0, 2000) || "Oxlint stopped without saying why.");
  return (JSON.parse(stdout.slice(from)) as { diagnostics: Found[] }).diagnostics;
}

/** It counts bytes, the editor counts letters. */
function spanIn(bytes: Buffer, offset: number, length: number): Span {
  const at = (n: number): [number, number] => {
    const before = bytes.subarray(0, n).toString("utf8");
    const line = before.lastIndexOf("\n") + 1;
    return [before.split("\n").length, before.length - line + 1];
  };
  return [...at(offset), ...at(offset + Math.max(1, length))];
}

export function oxProblem(path: string, bytes: Buffer, f: Found): Problem {
  const m = /^([\w-]+)\((.+)\)$/.exec(f.code ?? "");
  const rule = m ? (m[1] === "eslint" ? m[2]! : `${m[1]}/${m[2]}`) : null;
  const span = f.labels[0]?.span;
  return { path, at: span ? spanIn(bytes, span.offset, span.length) : [1, 1, 1, 2], level: rule === null || f.severity === "error" ? "error" : "warning", from: "Oxlint", rule, link: f.url ?? null, text: f.message, fixable: false, ...(rule === "no-unused-vars" ? { faded: "unused" as const } : {}) };
}

/** It only reads files, so text that is not saved gets one of its own for a moment. */
async function withCopy<T>(path: string, text: string, use: (file: string, folder: string) => Promise<T>): Promise<T> {
  const all = join(realPath(tmpdir()), "z7-checks");
  mkdirSync(all, { recursive: true });
  const folder = mkdtempSync(join(all, "ox-"));
  try {
    const file = join(folder, basename(path));
    writeFileSync(file, text);
    return await use(file, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const oxText = (where: Where, ox: Ox, path: string, text: string): Promise<Problem[]> =>
  withCopy(path, text, async (file, cwd) => {
    const r = await runFenced(where, process.execPath, [ox.program, ...rulesOf(ox), "-f", "json", file], { cwd, timeoutMs: 20_000 });
    const bytes = Buffer.from(text);
    return read(r.stdout, r.stderr, r.code).map((f) => oxProblem(path, bytes, f));
  });

export const oxFix = (where: Where, ox: Ox, path: string, text: string): Promise<string> =>
  withCopy(path, text, async (file, cwd) => {
    const r = await runFenced(where, process.execPath, [ox.program, ...rulesOf(ox), "--fix", "-f", "json", file], { cwd, timeoutMs: 20_000 });
    read(r.stdout, r.stderr, r.code);
    return readFileSync(file, "utf8");
  });

/** `files` lie in the root, each as the repo has it. */
export async function oxFiles(where: Where, ox: Ox, files: readonly string[], signal?: AbortSignal): Promise<Problem[]> {
  const out: Problem[] = [];
  const read1 = new Map<string, Buffer>();
  for (let i = 0; i < files.length; i += FEW) {
    const r = await runFenced(where, process.execPath, [ox.program, ...rulesOf(ox), "-f", "json", "--no-error-on-unmatched-pattern", ...files.slice(i, i + FEW).map((f) => join(where.root, f))], { timeoutMs: 180_000, signal });
    for (const f of read(r.stdout, r.stderr, r.code)) {
      const full = isAbsolute(f.filename) ? f.filename : resolve(where.root, f.filename);
      const path = relative(where.root, full);
      if (!read1.has(path)) read1.set(path, readFileSync(full));
      out.push(oxProblem(path, read1.get(path)!, f));
    }
  }
  return out;
}
