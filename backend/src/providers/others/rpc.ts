import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

/** What the other side answered instead of a result. */
export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}
/** It didn't answer in time. */
export class NoAnswer extends Error {}
/** It is gone. */
export class Ended extends NoAnswer {}

type Params = Record<string, unknown>;
export interface Heard {
  /** Something it wants to know. The answer, or a throw, goes back. */
  request(method: string, params: Params): Promise<unknown>;
  notify(method: string, params: Params): void;
}

/** JSON-RPC, one message a line, over the pipes of a program. */
export class Rpc {
  private readonly child: ChildProcess;
  private readonly heard: Heard;
  /** Codex leaves "jsonrpc" out. */
  private readonly head: object;
  private last = 0;
  private closed = false;
  private readonly waiting = new Map<number, { done: (result: unknown) => void; fail: (err: Error) => void }>();

  constructor(child: ChildProcess, heard: Heard, head: object = { jsonrpc: "2.0" }) {
    this.child = child;
    this.heard = heard;
    this.head = head;
    // A write to one that has just ended is known by its end.
    child.stdin!.on("error", () => {});
    createInterface({ input: child.stdout! }).on("line", (line) => this.read(line));
  }

  request<T = Record<string, unknown>>(method: string, params: Params | null, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Ended("it has ended"));
    const id = ++this.last;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => this.settle(id, (w) => w.fail(new NoAnswer(`${method} got no answer`))), timeoutMs);
      this.waiting.set(id, { done: (r) => (clearTimeout(timer), resolve(r as T)), fail: (err) => (clearTimeout(timer), reject(err)) });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: Params): void {
    this.write({ method, ...(params === undefined ? {} : { params }) });
  }

  /** Nothing more will come. */
  end(): void {
    this.closed = true;
    for (const id of [...this.waiting.keys()]) this.settle(id, (w) => w.fail(new Ended("it has ended")));
  }

  private settle(id: number, how: (w: { done: (result: unknown) => void; fail: (err: Error) => void }) => void): void {
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    if (w) how(w);
  }

  private read(line: string): void {
    let msg: { id?: number | string; method?: string; params?: Params; result?: unknown; error?: { code?: number; message?: string; data?: unknown } };
    try {
      msg = JSON.parse(line) as typeof msg;
      if (typeof msg !== "object" || msg === null) return;
    } catch {
      return; // something for a person to read
    }
    if (typeof msg.method !== "string") {
      const { error } = msg;
      if (typeof msg.id === "number") this.settle(msg.id, (w) => (error ? w.fail(new RpcError(error.code ?? 0, String(error.message ?? "no reason given"), error.data)) : w.done(msg.result)));
      return;
    }
    const { id, method, params = {} } = msg;
    if (id === undefined) return this.safely(method, () => this.heard.notify(method, params));
    // One that is wrong gets a no, never silence: it would wait for ever.
    void Promise.resolve()
      .then(() => this.heard.request(method, params))
      .then(
        (result) => this.write({ id, result }),
        (err: unknown) => this.write({ id, error: { code: err instanceof RpcError ? err.code : -32603, message: err instanceof Error ? err.message : "failed" } }),
      );
  }

  private safely(what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      console.error(`could not take in "${what}" of an agent program`, err);
    }
  }

  private write(msg: object): void {
    if (!this.closed && this.child.stdin!.writable) this.child.stdin!.write(`${JSON.stringify({ ...this.head, ...msg })}\n`);
  }
}
