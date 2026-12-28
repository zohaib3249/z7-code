import { appendFileSync, closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { FlowLine } from "../../../shared/workflows.ts";

const MAX_LINE = 10_000;
const MAX_LOG = 40 * 1024 * 1024;
const MAX_READ = 2 * 1024 * 1024;
const WRITE_MS = 200;
/** Colours and moves of the cursor: the page shows plain text. */
const CONTROL = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|[\x00-\x08\x0b-\x1f\x7f]/g;

/** What one job writes, a line each, read again from any place in it. */
export class JobLog {
  private readonly path: string;
  private readonly hidden = new Set<string>();
  private waiting = "";
  private size = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(path: string) {
    this.path = path;
    appendFileSync(path, "");
  }

  /** From now on shown as ***. */
  hide(text: string): void {
    for (const line of text.split(/\r?\n/)) if (line.trim().length > 2) this.hidden.add(line);
  }

  add(step: number, kind: FlowLine["kind"], text: string): void {
    if (this.size > MAX_LOG) return;
    // A line that is drawn over itself, as progress bars do: only how it ended.
    let shown = text.replace(/\r+$/, "").replace(/^.*\r/, "").replace(CONTROL, "");
    for (const secret of this.hidden) shown = shown.replaceAll(secret, "***");
    if (shown.length > MAX_LINE) shown = `${shown.slice(0, MAX_LINE)} … (${(shown.length - MAX_LINE).toLocaleString("en")} more letters)`;
    this.put({ step, kind, text: shown });
    if (this.size > MAX_LOG) this.put({ step, kind: "warning", text: "It writes too much. The rest is not kept." });
  }

  private put(line: FlowLine): void {
    const text = `${JSON.stringify([line.step, line.kind, line.text])}\n`;
    this.size += Buffer.byteLength(text);
    this.waiting += text;
    this.timer ??= setTimeout(() => this.write(), WRITE_MS);
  }

  write(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const text = this.waiting;
    this.waiting = "";
    if (text === "") return;
    try {
      appendFileSync(this.path, text);
    } catch (err) {
      console.error("could not write the log of a workflow", err);
    }
  }
}

/** Only whole lines, from a place that an earlier answer gave. */
export function readLog(path: string, from: number): { lines: FlowLine[]; next: number } {
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY);
  } catch {
    return { lines: [], next: 0 };
  }
  try {
    const { size } = fstatSync(file);
    const start = from > size ? 0 : from;
    const bytes = Buffer.alloc(Math.min(size - start, MAX_READ));
    const got = bytes.subarray(0, readSync(file, bytes, 0, bytes.length, start));
    const end = got.lastIndexOf(10) + 1;
    const lines = got.subarray(0, end).toString("utf8").split("\n").flatMap((l): FlowLine[] => {
      if (l === "") return [];
      const [step, kind, text] = JSON.parse(l) as [number, FlowLine["kind"], string];
      return [{ step, kind, text }];
    });
    return { lines, next: start + end };
  } finally {
    closeSync(file);
  }
}
