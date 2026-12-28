import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { AppError } from "../lib/errors.ts";
import { plainText } from "./mask.ts";

const KEEP = 20_000;
const MAX_LINE = 10_000;
const WAIT_MS = 1_000;
/** Nobody asked for so long: the page is closed. */
const IDLE_MS = 45_000;
const AT_ONCE = 5_000;

interface Log {
  place: string;
  lines: string[];
  /** The number of the first line that is still here. */
  first: number;
  over: string | null;
  used: number;
  end(): void;
}

/** What services, containers and pods write, line by line. In memory only, while a page looks at it. */
export class Logs {
  private readonly all = new Map<string, Log>();
  private readonly timer: NodeJS.Timeout;

  constructor() {
    this.timer = setInterval(() => {
      for (const [id, l] of this.all) if (Date.now() - l.used > IDLE_MS) this.end(id);
    }, 10_000).unref();
  }

  /** `why` = in plain words, from what it complained about and how it ended. "" = it just ended. */
  start(place: string, child: ChildProcess, end: () => void, why: (said: string, code: number | null) => string): string {
    const id = randomUUID();
    const l: Log = { place, lines: [], first: 0, over: null, used: Date.now(), end };
    this.all.set(id, l);
    let rest = "";
    let said = "";
    const take = (text: string) => {
      const lines = (rest + text).split("\n");
      rest = lines.pop()!;
      if (rest.length > MAX_LINE) lines.push(rest.slice(0, MAX_LINE)), (rest = "");
      for (const line of lines) l.lines.push(plainText(line).slice(0, MAX_LINE));
      if (l.lines.length > KEEP * 1.1) {
        const gone = l.lines.length - KEEP;
        l.lines.splice(0, gone);
        l.first += gone;
      }
    };
    child.stdout!.setEncoding("utf8").on("data", take);
    child.stderr!.setEncoding("utf8").on("data", (t: string) => (said = (said + t).slice(-4_000)));
    const over = (code: number | null) => {
      if (l.over !== null) return;
      if (rest !== "") take("\n");
      l.over = why(said, code);
    };
    child.once("close", over).once("error", () => over(null));
    return id;
  }

  async read(id: string, from: number): Promise<{ lines: string[]; first: number; next: number; over: string | null }> {
    const l = this.all.get(id);
    if (!l) throw new AppError("not_found", "This log is closed. Open it again.");
    l.used = Date.now();
    for (const until = Date.now() + WAIT_MS; l.over === null && l.first + l.lines.length <= from && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
    const at = Math.max(from, l.first);
    const lines = l.lines.slice(at - l.first, at - l.first + AT_ONCE);
    const next = at + lines.length;
    return { lines, first: l.first, next, over: next < l.first + l.lines.length ? null : l.over };
  }
  end(id: string): void {
    this.all.get(id)?.end();
    this.all.delete(id);
  }
  endAll(place?: string): void {
    for (const [id, l] of this.all) if (place === undefined || l.place === place) this.end(id);
  }
  close(): void {
    clearInterval(this.timer);
    this.endAll();
  }
}
