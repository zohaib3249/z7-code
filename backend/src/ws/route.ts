import { isTwelve } from "../../../shared/clock.ts";
import type { IncomingMessage } from "node:http";
import type { Context, Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import { CLOSE_PROTOCOL_MISMATCH, PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { Connection, type SocketLike } from "./connection.ts";
import { deviceOf } from "../link/fromDevice.ts";
import type { Changes } from "../lib/changes.ts";
import type { MethodRegistry } from "./methods.ts";
import type { Topics } from "./subscription.ts";
import { originGuard } from "./origin.ts";
import { isOwnChild } from "./peer.ts";
import { system } from "../system/index.ts";

export interface WsRouteOptions {
  /** Changes on every server start; a client that sees a new one knows in-flight text is gone. */
  bootId: string;
  port: () => number;
  heartbeatMs?: number;
  methods: MethodRegistry;
  topics: Topics;
  changes?: Changes;
}

/** The guard let only our own addresses through; none at all is a program, not a page. One that an agent started may say it is a page, so it is looked at where it comes from. */
export function pageCheck(c: Context): () => Promise<boolean> {
  // It proved itself with its own secret (link/door.ts).
  if (deviceOf(c) !== undefined) return () => Promise.resolve(true);
  const says = Boolean(c.req.header("origin"));
  const port = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket.remotePort;
  let answer: Promise<boolean> | undefined;
  return () => (answer ??= says ? isOwnChild(port).then((own) => !own) : Promise.resolve(false));
}

export function registerWsRoute(app: Hono, upgradeWebSocket: UpgradeWebSocket<unknown>, opts: WsRouteOptions): void {
  app.get(
    "/ws",
    originGuard(opts.port),
    upgradeWebSocket((c) => {
      const versionOk = c.req.query("v") === String(PROTOCOL_VERSION);
      const fromPage = pageCheck(c);
      let conn: Connection | undefined;
      let stopChanges: (() => void) | undefined;
      return {
        onOpen(_event, ws) {
          conn = new Connection(ws.raw as SocketLike, { heartbeatMs: opts.heartbeatMs, methods: opts.methods, topics: opts.topics, fromPage, fromDevice: deviceOf(c) !== undefined });
          conn.send({ t: "hello", protocol: PROTOCOL_VERSION, bootId: opts.bootId, serverTime: new Date().toISOString(), twelve: isTwelve(), system: { id: system.id, name: system.name, fileManager: system.fileManager } });
          if (!versionOk) conn.closeWith(CLOSE_PROTOCOL_MISMATCH, "This page is out of date. Reload it to reconnect.");
          else stopChanges = opts.changes?.listen((what, chats) => conn?.send({ t: "changed", what, ...(chats && { chats }) }));
        },
        onMessage(event) {
          conn?.onMessage(event.data);
        },
        onClose() {
          stopChanges?.();
          conn?.close();
        },
        onError() {
          stopChanges?.();
          conn?.close();
        },
      };
    }),
  );
}
