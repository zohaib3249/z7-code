import type { FromTerminal, TerminalInfo, ToTerminal } from "../../../shared/work.ts";

export type LineState = "connecting" | "open" | "lost" | "closed" | "ended" | "refused";

/** Kept as told by the server, see ws/terminal.ts there. */
const CLOSE_NO_TERMINAL = 4404;
const CLOSE_NOT_THE_PAGE = 4403;
const FIRST_RETRY_MS = 300;
const MAX_RETRY_MS = 5000;

/** What draws it. `drawn` is called when it is on the screen. */
export interface Glass {
  write(data: string, drawn: () => void): void;
  /** Everything comes again after a lost connection. */
  clear(): void;
  size(cols: number, rows: number): void;
}
/** The part of the browser's WebSocket we use. */
export interface Socket {
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  readyState: number;
  send(data: string): void;
  close(): void;
}

/** The wire between a terminal on the page and its shell. Comes back by itself. */
export class TerminalLine {
  private socket: Socket | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wait = FIRST_RETRY_MS;
  private wanted: { cols: number; rows: number } | null = null;
  /** What was there before is being drawn: what the drawing answers to old questions must not be typed again. */
  private repeating = false;
  private over = false;
  private readonly glass: Glass;
  private readonly tell: (state: LineState, code: number | null) => void;
  private readonly connect: () => Socket;

  constructor(glass: Glass, tell: (state: LineState, code: number | null) => void, connect: () => Socket) {
    this.glass = glass;
    this.tell = tell;
    this.connect = connect;
    this.start();
  }

  type(data: string): void {
    if (!this.repeating) this.send({ t: "in", d: data });
  }

  resize(cols: number, rows: number): void {
    this.wanted = { cols, rows };
    this.send({ t: "size", cols, rows });
  }

  stop(): void {
    this.over = true;
    clearTimeout(this.timer);
    this.socket?.close();
  }

  private send(m: ToTerminal): void {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(m));
  }

  private start(): void {
    const socket = (this.socket = this.connect());
    let first = true;
    let ended = false;
    socket.onmessage = (e) => {
      if (this.over) return;
      const m = JSON.parse(String(e.data)) as FromTerminal;
      if (m.t === "size") this.glass.size(m.cols, m.rows);
      else if (m.t === "end") {
        ended = true;
        this.tell("ended", m.code);
      } else {
        if (first) {
          first = false;
          this.repeating = true;
          this.wait = FIRST_RETRY_MS;
          this.glass.clear();
          this.glass.write(m.d, () => {
            this.repeating = false;
            this.send({ t: "drawn", n: m.d.length });
          });
          this.tell("open", null);
          if (this.wanted) this.send({ t: "size", ...this.wanted });
        } else this.glass.write(m.d, () => this.send({ t: "drawn", n: m.d.length }));
      }
    };
    socket.onclose = ({ code }) => {
      if (this.over || ended) return;
      if (code === CLOSE_NO_TERMINAL) return this.tell("closed", null);
      if (code === CLOSE_NOT_THE_PAGE) return this.tell("refused", null);
      this.tell("lost", null);
      this.timer = setTimeout(() => this.start(), this.wait);
      this.wait = Math.min(MAX_RETRY_MS, this.wait * 2);
    };
  }
}

/** The one the address asks for, or the closest one that is there. */
export const pickTerminal = (list: readonly TerminalInfo[], number: number): TerminalInfo | null => list.find((t) => t.number === number) ?? list.findLast((t) => t.number < number) ?? list[0] ?? null;
