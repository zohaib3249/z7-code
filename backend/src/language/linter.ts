import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { startFenced, type Where } from "./fenced.ts";

export interface LintMessage {
  ruleId: string | null;
  severity: number;
  fatal?: boolean;
  message: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  fix?: { range: [number, number]; text: string };
  suggestions?: { desc: string; fix: { range: [number, number]; text: string } }[];
}
export type RunnerAsk =
  | { do: "lint" | "lintFix"; folder: string; path: string; text: string }
  | { do: "lintFiles"; folder: string; files: string[] }
  | { do: "format"; folder: string; root: string; path: string; text: string };
export interface RunnerAnswers {
  lint: { messages: LintMessage[]; links: Record<string, string> };
  lintFix: { text: string | null };
  lintFiles: { files: { path: string; messages: LintMessage[] }[]; links: Record<string, string> };
  format: { text: string | null };
}

/** The other side of `runner.ts`. It is started when it is asked for something, and again after it ended. */
export class Runner {
  private readonly where: () => Where;
  private child: ChildProcess | null = null;
  private readonly waits = new Map<number, { yes: (v: unknown) => void; no: (e: Error) => void }>();
  private n = 0;

  constructor(where: () => Where) {
    this.where = where;
  }

  ask<A extends RunnerAsk>(ask: A, ms = 60_000): Promise<RunnerAnswers[A["do"]]> {
    const child = this.child ?? this.start();
    const id = ++this.n;
    return new Promise((yes, no) => {
      // A rule that never ends can't be called off, so the whole program goes.
      const timer = setTimeout(() => (no(new Error("It took too long.")), this.stop()), ms);
      this.waits.set(id, { yes: (v) => (clearTimeout(timer), yes(v as RunnerAnswers[A["do"]])), no: (e) => (clearTimeout(timer), no(e)) });
      child.stdin!.write(`${JSON.stringify({ id, ...ask })}\n`);
    });
  }

  stop(): void {
    this.child?.kill("SIGKILL");
    this.child = null;
    this.gone();
  }

  private start(): ChildProcess {
    const child = startFenced(this.where(), process.execPath, [join(import.meta.dirname, "runner.ts")]);
    this.child = child;
    const over = () => {
      if (this.child !== child) return;
      this.child = null;
      this.gone();
    };
    child.on("exit", over);
    child.on("error", over);
    child.stdin!.on("error", () => {});
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (this.child !== child) return;
      let said: { id: number; ok?: unknown; error?: string };
      try {
        said = JSON.parse(line) as typeof said;
      } catch {
        return;
      }
      const w = this.waits.get(said.id);
      this.waits.delete(said.id);
      if (said.error !== undefined) w?.no(new Error(said.error));
      else w?.yes(said.ok);
    });
    return child;
  }

  private gone(): void {
    for (const w of this.waits.values()) w.no(new Error("The check stopped before it was done."));
    this.waits.clear();
  }
}
