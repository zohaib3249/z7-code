import type { ServerMsg } from "../../../shared/protocol.ts";
import type { SocketLike } from "../ws/connection.ts";

/** In-memory socket for Connection unit tests. */
export class FakeSocket implements SocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly sent: ServerMsg[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  /** Called after each frame is recorded (e.g. to raise bufferedAmount after a big snapshot). */
  onSend: ((msg: ServerMsg) => void) | null = null;

  send(data: string): void {
    const msg = JSON.parse(data) as ServerMsg;
    this.sent.push(msg);
    this.onSend?.(msg);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  of<T extends ServerMsg["t"]>(t: T): Extract<ServerMsg, { t: T }>[] {
    return this.sent.filter((m): m is Extract<ServerMsg, { t: T }> => m.t === t);
  }
}
