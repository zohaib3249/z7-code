import type { ChildProcess } from "node:child_process";
import { AppError } from "../lib/errors.ts";
import { folderOf, joined, nameOf } from "./names.ts";
import { type Master, sessionProblem } from "./ssh.ts";

// SFTP as ssh speaks it (version 3), over the connection that is there already. The program `sftp` only prints lists for
// people to read: no exact times, no progress, and names with a line break fall apart.

const PIECE = 32 * 1024;
const AT_ONCE = 32;
const T = { INIT: 1, OPEN: 3, CLOSE: 4, READ: 5, WRITE: 6, LSTAT: 7, SETSTAT: 9, OPENDIR: 11, READDIR: 12, REMOVE: 13, MKDIR: 14, RMDIR: 15, REALPATH: 16, STAT: 17, RENAME: 18, STATUS: 101, HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105, EXTENDED: 200 } as const;
const READ = 1, WRITE = 2, CREATE = 8, EMPTY = 16, NEW = 32;

export interface Attrs {
  size: number;
  at: number;
  /** With the kind of file in it. */
  mode: number;
  uid: number;
}
export interface Entry extends Attrs {
  name: string;
  /** Like a line of `ls -l`: the names of the owner and group are only there. */
  long: string;
}
export const isFolder = (a: Attrs): boolean => (a.mode & 0o170000) === 0o040000;
export const isLink = (a: Attrs): boolean => (a.mode & 0o170000) === 0o120000;
export const isFile = (a: Attrs): boolean => (a.mode & 0o170000) === 0o100000;

export class SftpError extends AppError {
  /** 2 = not there, 3 = not allowed, 4 = anything else, as the protocol has it. */
  readonly status: number;
  constructor(status: number, message: string) {
    super(status === 2 ? "not_found" : "conflict", message);
    this.status = status;
  }
}
const plain = (status: number, path: string): string => {
  const name = path === "/" ? "/" : nameOf(path);
  if (status === 2) return `“${name}” is not there any more. Refresh the list.`;
  if (status === 3) return `Your user on the server is not allowed to do this with “${name}”. Ask who runs the server, or sign in as another user.`;
  if (status === 8) return "This server can't do that over its file connection.";
  return `The server could not do this with “${name}”. There may be no room left, or something with this name is there already.`;
};

const str = (text: string | Buffer): Buffer => {
  const b = Buffer.from(text as string);
  const out = Buffer.allocUnsafe(4 + b.length);
  out.writeUInt32BE(b.length);
  b.copy(out, 4);
  return out;
};
const int = (n: number): Buffer => {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const long = (n: number): Buffer => {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const NO_ATTRS = int(0);
const modeAttrs = (mode: number) => Buffer.concat([int(4), int(mode)]);

class Reader {
  private at = 0;
  private readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
  int(): number {
    return this.b.readUInt32BE((this.at += 4) - 4);
  }
  bytes(): Buffer {
    const n = this.int();
    return this.b.subarray(this.at, (this.at += n));
  }
  attrs(): Attrs {
    const has = this.int();
    const a: Attrs = { size: 0, at: 0, mode: 0, uid: -1 };
    if (has & 1) a.size = Number(this.b.readBigUInt64BE((this.at += 8) - 8));
    if (has & 2) {
      a.uid = this.int();
      this.int();
    }
    if (has & 4) a.mode = this.int();
    if (has & 8) {
      this.int();
      a.at = this.int();
    }
    if (has & 0x80000000) for (let n = this.int(); n > 0; n--) this.bytes(), this.bytes();
    return a;
  }
}

interface Answer {
  type: number;
  body: Buffer;
}

/** One file channel. Many questions may be on their way at once. */
export class Sftp {
  readonly gone: Promise<void>;
  over = false;
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { done: (a: Answer) => void; fail: (e: Error) => void }>();
  private pieces: Buffer[] = [];
  private have = 0;
  private last = 0;
  private said = "";
  private hello: ((ok: boolean) => void) | null = null;
  private canReplace = false;

  private constructor(child: ChildProcess) {
    this.child = child;
    child.stdout!.on("data", (d: Buffer) => this.read(d));
    child.stderr!.setEncoding("utf8").on("data", (t: string) => (this.said = (this.said + t).slice(-2_000)));
    this.gone = new Promise((done) => {
      const end = () => {
        if (this.over) return;
        this.over = true;
        this.hello?.(false);
        for (const w of this.waiting.values()) w.fail(this.lost());
        this.waiting.clear();
        done();
      };
      child.once("close", end).once("error", end);
    });
  }

  static async open(master: Master): Promise<Sftp> {
    const s = new Sftp(master.start(["-s"], "sftp"));
    const ok = new Promise<boolean>((r) => (s.hello = r));
    s.send(Buffer.concat([Buffer.from([T.INIT]), int(3)]));
    const timer = setTimeout(() => s.end(), 20_000);
    const fine = await ok;
    clearTimeout(timer);
    if (!fine) throw new AppError("conflict", sessionProblem(s.said) ?? "This server does not offer its files over ssh. Use a terminal there.");
    return s;
  }

  end(): void {
    this.child.kill("SIGTERM");
  }
  private lost(): AppError {
    return new AppError("conflict", sessionProblem(this.said) ?? "The connection to the server was lost. Connect again.");
  }

  private send(body: Buffer): void {
    this.child.stdin!.write(Buffer.concat([int(body.length), body]));
  }
  private read(d: Buffer): void {
    this.pieces.push(d);
    this.have += d.length;
    if (this.have < 5) return;
    let all = this.pieces.length === 1 ? d : Buffer.concat(this.pieces);
    // A shell file of the server that prints something would come first here.
    if (this.hello && all[4] !== 2) return void this.end();
    while (all.length >= 4) {
      const n = all.readUInt32BE(0);
      if (n > 64 * 1024 * 1024) return void this.end();
      if (all.length < 4 + n) break;
      this.packet(all.subarray(4, 4 + n));
      all = all.subarray(4 + n);
    }
    this.pieces = all.length === 0 ? [] : [all];
    this.have = all.length;
  }
  private packet(p: Buffer): void {
    if (this.hello) {
      this.canReplace = p.includes("posix-rename@openssh.com");
      this.hello(true);
      this.hello = null;
      return;
    }
    const id = p.readUInt32BE(1);
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    w?.done({ type: p[0]!, body: p.subarray(5) });
  }
  private ask(type: number, ...parts: Buffer[]): Promise<Answer> {
    if (this.over) return Promise.reject(this.lost());
    const id = (this.last = (this.last + 1) >>> 0);
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail });
      this.send(Buffer.concat([Buffer.from([type]), int(id), ...parts]));
    });
  }
  /** Throws unless it is what was asked for. Null = the end was reached. */
  private async want(type: number, path: string, asked: Promise<Answer>): Promise<Reader | null> {
    const a = await asked;
    if (a.type === type && type !== T.STATUS) return new Reader(a.body);
    if (a.type !== T.STATUS) throw new SftpError(4, plain(4, path));
    const status = a.body.readUInt32BE(0);
    if (status === 0 || (status === 1 && type !== T.STATUS)) return null;
    throw new SftpError(status, plain(status, path));
  }
  private async do(path: string, type: number, ...parts: Buffer[]): Promise<void> {
    await this.want(T.STATUS, path, this.ask(type, ...parts));
  }

  async real(path: string): Promise<string> {
    const r = (await this.want(T.NAME, path, this.ask(T.REALPATH, str(path))))!;
    r.int();
    return r.bytes().toString();
  }
  /** Where a link leads counts. */
  async stat(path: string): Promise<Attrs> {
    return (await this.want(T.ATTRS, path, this.ask(T.STAT, str(path))))!.attrs();
  }
  async lstat(path: string): Promise<Attrs> {
    return (await this.want(T.ATTRS, path, this.ask(T.LSTAT, str(path))))!.attrs();
  }
  async find(path: string): Promise<Attrs | null> {
    return this.lstat(path).catch((err: unknown) => {
      if (err instanceof SftpError && err.status === 2) return null;
      throw err;
    });
  }

  async list(path: string, most = Infinity): Promise<{ entries: Entry[]; cut: boolean }> {
    const handle = await this.open(path, T.OPENDIR);
    const entries: Entry[] = [];
    try {
      while (entries.length < most) {
        const r = await this.want(T.NAME, path, this.ask(T.READDIR, handle));
        if (r === null) return { entries, cut: false };
        for (let n = r.int(); n > 0; n--) {
          const name = r.bytes().toString();
          const long = r.bytes().toString();
          const attrs = r.attrs();
          // A server that means harm could send a way out of the folder here.
          if (name !== "." && name !== ".." && name !== "" && !/[/\0]/.test(name)) entries.push({ name, long, ...attrs });
        }
      }
      return { entries, cut: true };
    } finally {
      await this.close(handle);
    }
  }

  private async open(path: string, type: number, ...parts: Buffer[]): Promise<Buffer> {
    return str((await this.want(T.HANDLE, path, this.ask(type, str(path), ...parts)))!.bytes());
  }
  private async close(handle: Buffer): Promise<void> {
    if (!this.over) await this.ask(T.CLOSE, handle).catch(() => {});
  }

  /** In order, a piece at a time. `most` = no more than this. */
  async *parts(path: string, most = Infinity, signal?: AbortSignal): AsyncGenerator<Buffer> {
    const handle = await this.open(path, T.OPEN, int(READ), NO_ATTRS);
    const get = async (at: number, size: number): Promise<Buffer> => {
      const r = await this.want(T.DATA, path, this.ask(T.READ, handle, long(at), int(size)));
      if (r === null) return Buffer.alloc(0);
      const got = r.bytes();
      // Fewer than asked for doesn't mean the end.
      return got.length === 0 || got.length === size ? got : Buffer.concat([got, await get(at + got.length, size - got.length)]);
    };
    const ahead: Promise<Buffer>[] = [];
    let at = 0;
    try {
      for (;;) {
        // Few at first: most files are small.
        while (ahead.length < Math.min(AT_ONCE, 2 + at / PIECE) && at < most) {
          const size = Math.min(PIECE, most - at);
          const next = get(at, size);
          next.catch(() => {});
          ahead.push(next);
          at += size;
        }
        const next = await ahead.shift();
        signal?.throwIfAborted();
        if (next === undefined || next.length === 0) return;
        yield next;
        if (next.length < PIECE) return;
      }
    } finally {
      await Promise.allSettled(ahead);
      await this.close(handle);
    }
  }
  async bytes(path: string, most: number): Promise<Buffer> {
    const all: Buffer[] = [];
    for await (const p of this.parts(path, most)) all.push(p);
    return Buffer.concat(all);
  }

  /** `how`: "new" = nothing may be there; "empty" = what is there is written over in place, with its owner and rights. */
  async write(path: string, from: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, how: "new" | "empty", wrote: (bytes: number) => void = () => {}, signal?: AbortSignal): Promise<void> {
    const handle = await this.open(path, T.OPEN, int(WRITE | CREATE | (how === "new" ? NEW : EMPTY)), NO_ATTRS);
    const under = new Set<Promise<void>>();
    let failed: unknown;
    let at = 0;
    try {
      for await (const given of from) {
        for (let i = 0; i < given.length; i += PIECE) {
          signal?.throwIfAborted();
          const piece = Buffer.from(given.buffer, given.byteOffset + i, Math.min(PIECE, given.length - i));
          const one: Promise<void> = this.do(path, T.WRITE, handle, long(at), str(piece)).then(() => wrote(piece.length), (e) => void (failed ??= e)).finally(() => under.delete(one));
          under.add(one);
          at += piece.length;
          while (under.size >= AT_ONCE) await Promise.race(under);
          if (failed) throw failed;
        }
      }
      await Promise.all(under);
      if (failed) throw failed;
    } finally {
      await Promise.all(under);
      await this.close(handle);
    }
  }

  folder(path: string): Promise<void> {
    return this.do(path, T.MKDIR, str(path), NO_ATTRS);
  }
  mode(path: string, mode: number): Promise<void> {
    return this.do(path, T.SETSTAT, str(path), modeAttrs(mode));
  }
  remove(path: string): Promise<void> {
    return this.do(path, T.REMOVE, str(path));
  }
  /** Fails when something is there. */
  async rename(from: string, to: string): Promise<void> {
    if ((await this.find(to)) !== null) throw new SftpError(4, `“${nameOf(to)}” is there already. Choose another name.`);
    await this.do(from, T.RENAME, str(from), str(to));
  }
  /** In place of what is there, in one step where the server can. */
  async replace(from: string, to: string): Promise<void> {
    if (this.canReplace) return this.do(to, T.EXTENDED, str("posix-rename@openssh.com"), str(from), str(to));
    if ((await this.find(to)) !== null) await this.remove(to);
    await this.do(to, T.RENAME, str(from), str(to));
  }

  /** With all that is in it. Links go themselves, not what they lead to. */
  async removeAll(path: string, signal?: AbortSignal): Promise<void> {
    if (!isFolder(await this.lstat(path))) return this.remove(path);
    await this.empty(path, signal);
  }
  private async empty(path: string, signal?: AbortSignal): Promise<void> {
    const { entries } = await this.list(path);
    await each(entries.filter((e) => !isFolder(e)), (e) => (signal?.throwIfAborted(), this.remove(joined(path, e.name))));
    for (const e of entries.filter(isFolder)) await this.empty(joined(path, e.name), signal);
    await this.do(path, T.RMDIR, str(path));
  }
  /** Folders on the way that are missing are made. */
  async folders(path: string): Promise<void> {
    const at = await this.stat(path).catch(() => null);
    if (at && isFolder(at)) return;
    if (at) throw new SftpError(4, `“${nameOf(path)}” is a file, so nothing can be put into it.`);
    await this.folders(folderOf(path));
    // Another upload may have made it just now.
    await this.folder(path).catch(async (err) => {
      if (!(await this.stat(path).then(isFolder, () => false))) throw err;
    });
  }
}

/** A few at a time. */
export async function each<V>(all: readonly V[], work: (v: V) => Promise<unknown>, atOnce = AT_ONCE): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, all.length) }, async () => {
    while (i < all.length) await work(all[i++]!);
  }));
}
