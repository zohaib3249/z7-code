import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { ToTerminal } from "../../../shared/work.ts";
import type { Terminals } from "../workspace/terminals.ts";
import type { SocketLike } from "./connection.ts";
import { PAGE_ONLY_MESSAGE } from "./methods.ts";
import { originGuard } from "./origin.ts";
import { pageCheck } from "./route.ts";

export const CLOSE_NO_TERMINAL = 4404;
export const CLOSE_NOT_THE_PAGE = 4403;
const MAX_INPUT = 1024 * 1024;

/** One terminal on one page. Apart from the other socket: it writes much more, and nobody else may read it. */
export function registerTerminalRoute(app: Hono, upgradeWebSocket: UpgradeWebSocket<unknown>, terminals: Terminals, port: () => number): void {
  app.get(
    "/ws/terminal",
    originGuard(port),
    upgradeWebSocket((c) => {
      const isPage = pageCheck(c);
      const { chat = "", id = "" } = c.req.query();
      let held: ReturnType<Terminals["attach"]> = null;
      let gone = false;
      let sent = 0;
      const early: unknown[] = [];
      const take = (data: unknown) => {
        let m: ToTerminal;
        try {
          m = JSON.parse(String(data)) as ToTerminal;
        } catch {
          return;
        }
        if (m?.t === "in" && typeof m.d === "string" && m.d.length <= MAX_INPUT) held?.type(m.d);
        else if (m?.t === "size" && Number.isInteger(m.cols) && Number.isInteger(m.rows)) held?.resize(m.cols, m.rows);
        else if (m?.t === "drawn" && Number.isInteger(m.n) && m.n > 0) sent = Math.max(0, sent - m.n);
      };
      return {
        async onOpen(_event, ws) {
          const socket = ws.raw as SocketLike;
          if (!(await isPage())) return socket.close(CLOSE_NOT_THE_PAGE, PAGE_ONLY_MESSAGE);
          if (gone) return;
          const send = (m: object) => socket.readyState === 1 && socket.send(JSON.stringify(m));
          held = terminals.attach(chat, id, {
            get waiting() {
              return sent;
            },
            out: (d) => {
              sent += d.length;
              send({ t: "out", d });
            },
            size: (cols, rows) => void send({ t: "size", cols, rows }),
            ended: (code) => void send({ t: "end", code }),
          });
          if (!held) return socket.close(CLOSE_NO_TERMINAL, "This terminal is closed.");
          for (const data of early.splice(0)) take(data);
        },
        onMessage(event) {
          if (held) take(event.data);
          else if (early.length < 100) early.push(event.data);
        },
        onClose() {
          gone = true;
          held?.leave();
          held = null;
        },
        onError() {
          gone = true;
          held?.leave();
          held = null;
        },
      };
    }),
  );
}
