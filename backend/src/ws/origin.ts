import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { Context, MiddlewareHandler } from "hono";
import { deviceOf } from "../link/fromDevice.ts";
import { system } from "../system/index.ts";
import { isOwnChild } from "./peer.ts";

/** Vite dev server (frontend/vite.config.ts). */
export const VITE_DEV_PORT = 5310;

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost"]);

/** Origins a browser page may open the socket / call mutating APIs from. */
export function allowedOrigins(serverPort: number): Set<string> {
  const out = new Set<string>();
  for (const host of LOCAL_HOSTNAMES) {
    out.add(`http://${host}:${VITE_DEV_PORT}`);
    out.add(`http://${host}:${serverPort}`);
  }
  return out;
}

/**
 * Missing Origin = not a browser page (curl, tests, same-origin GET) → allowed.
 * Otherwise it must be one of ours. Without this, any website open in the browser could
 * connect to ws://127.0.0.1:<port>/ws and start runs.
 */
export function isOriginAllowed(origin: string | undefined, allowed: ReadonlySet<string>): boolean {
  if (origin === undefined || origin === "") return true;
  return allowed.has(origin.toLowerCase());
}

/** Host must be loopback by name, so a DNS-rebinding page (evil.test → 127.0.0.1) is refused. */
export function isHostAllowed(host: string | undefined): boolean {
  if (!host) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return LOCAL_HOSTNAMES.has(hostname);
}

/** 403 before any upgrade or handler runs. `port()` is read per request (tests listen on port 0). */
export function originGuard(port: () => number): MiddlewareHandler {
  return async (c, next) => {
    // Its address was looked at already, by the listener for devices (link/door.ts).
    if (deviceOf(c) !== undefined) return next();
    if (!isHostAllowed(c.req.header("host"))) {
      return c.text(`This server only accepts connections addressed to 127.0.0.1 or localhost. Open the app at http://127.0.0.1:${port()}.`, 403);
    }
    if (!isOriginAllowed(c.req.header("origin"), allowedOrigins(port()))) {
      return c.text("This page is not allowed to talk to Z7 Code. Open the app from its own address.", 403);
    }
    // On a Mac the lock closes this port to agents. On Linux it can't, and Windows has no lock, so none of them gets in here, not even to read.
    if (!system.closesPorts && (await comesFromUs(c))) return c.text("A program that was started inside of Z7 Code can't use Z7 Code itself. Open it in the browser or in its own window.", 403);
    await next();
  };
}

/** Per connection: a page asks for many things over one. */
const looked = new WeakMap<Socket, Promise<boolean>>();
function comesFromUs(c: Context): Promise<boolean> {
  const socket = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket;
  if (!socket) return Promise.resolve(false);
  const known = looked.get(socket) ?? isOwnChild(socket.remotePort);
  looked.set(socket, known);
  return known;
}
