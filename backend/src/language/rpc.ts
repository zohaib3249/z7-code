import type { ChildProcess } from "node:child_process";

interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}

/** Talks with a language server over its standard input and output (the Language Server Protocol). */
export class Rpc {
  private readonly child: ChildProcess;
  private readonly asked = new Map<number, { yes: (value: unknown) => void; no: (err: Error) => void; timer: NodeJS.Timeout }>();
  private kept: Buffer = Buffer.alloc(0);
  private n = 0;
  private over = false;
  /** What the server says by itself. */
  heard: (method: string, params: unknown) => void = () => {};
  /** What it asks us; the answer goes back. */
  answers: (method: string, params: unknown) => unknown = () => null;

  constructor(child: ChildProcess) {
    this.child = child;
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", (chunk: Buffer) => this.take(chunk));
    child.on("exit", () => this.end());
    child.on("error", () => this.end());
  }

  tell(method: string, params: unknown): void {
    this.send({ method, params });
  }

  ask<T>(method: string, params: unknown, ms = 15_000): Promise<T> {
    if (this.over) return Promise.reject(new Error("the language server has ended"));
    const id = ++this.n;
    return new Promise<T>((yes, no) => {
      const timer = setTimeout(() => {
        this.asked.delete(id);
        this.tell("$/cancelRequest", { id });
        no(new Error(`the language server did not answer ${method}`));
      }, ms);
      this.asked.set(id, { yes: yes as (value: unknown) => void, no, timer });
      this.send({ id, method, params });
    });
  }

  private send(message: Message): void {
    if (this.over) return;
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.child.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  private end(): void {
    this.over = true;
    for (const { no, timer } of this.asked.values()) {
      clearTimeout(timer);
      no(new Error("the language server has ended"));
    }
    this.asked.clear();
  }

  private take(chunk: Buffer): void {
    this.kept = this.kept.length === 0 ? chunk : Buffer.concat([this.kept, chunk]);
    for (;;) {
      const head = this.kept.indexOf("\r\n\r\n");
      if (head < 0) return;
      const size = Number(/content-length: *(\d+)/i.exec(this.kept.toString("latin1", 0, head))?.[1] ?? 0);
      if (this.kept.length < head + 4 + size) return;
      const body = this.kept.toString("utf8", head + 4, head + 4 + size);
      this.kept = this.kept.subarray(head + 4 + size);
      try {
        this.got(JSON.parse(body) as Message);
      } catch (err) {
        console.error("a language server said something that can't be read", err);
      }
    }
  }

  private got(m: Message): void {
    if (m.method !== undefined) {
      if (m.id === undefined) return this.heard(m.method, m.params);
      return this.send({ id: m.id, result: this.answers(m.method, m.params) ?? null });
    }
    const waits = this.asked.get(m.id as number);
    if (!waits) return;
    this.asked.delete(m.id as number);
    clearTimeout(waits.timer);
    if (m.error) waits.no(new Error(m.error.message));
    else waits.yes(m.result);
  }
}
