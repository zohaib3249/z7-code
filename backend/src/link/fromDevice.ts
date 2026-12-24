import type { IncomingMessage } from "node:http";
import type { Context } from "hono";

/** Requests of paired devices, marked by the listener (door.ts) after it looked at them. Nothing in a request can claim it. */
const known = new WeakMap<IncomingMessage, string>();

export const markDevice = (req: IncomingMessage, id: string): void => void known.set(req, id);

/** The id of the device this comes from; undefined = from this computer. */
export const deviceOf = (c: Context): string | undefined => {
  const incoming = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming;
  return incoming && known.get(incoming);
};
