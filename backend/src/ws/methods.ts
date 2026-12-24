import type { MethodName, MethodResult, WireError } from "../../../shared/protocol.ts";
import { AppError } from "../lib/errors.ts";

/** Params arrive as `unknown`; each handler checks them and throws `AppError("bad_request", …)`. */
export type MethodHandler<M extends MethodName> = (params: unknown) => MethodResult<M> | Promise<MethodResult<M>>;

export const UNKNOWN_METHOD_MESSAGE =
  "The server doesn't know this action. Reload the page to get the current version of the app.";
export const PAGE_ONLY_MESSAGE = "Only the page of Z7 Code can do this. Open the app in the browser.";
export const HERE_ONLY_MESSAGE = "This can only be done on the computer itself, not from another device.";
export const INTERNAL_ERROR_MESSAGE =
  "Something went wrong on the server. Try again; if it keeps happening, restart Z7 Code.";

/** Method name → handler. Other areas register their methods here; the socket layer only routes. */
export class MethodRegistry {
  private readonly handlers = new Map<string, (params: unknown) => unknown>();
  private readonly ofThePage = new Set<string>();
  private readonly ofThisComputer = new Set<string>();
  private readonly notFrom = new Map<string, (params: unknown) => boolean>();

  /** `pageOnly` = only for our own page, not for another program on this computer. `hereOnly` = not from a paired device. */
  register<M extends MethodName>(name: M, handler: MethodHandler<M>, { pageOnly = false, hereOnly = false } = {}): void {
    if (pageOnly) this.ofThePage.add(name);
    if (hereOnly) this.ofThisComputer.add(name);
    if (this.handlers.has(name)) throw new Error(`method ${name} is registered twice`);
    this.handlers.set(name, handler);
  }

  /** The same for methods that are registered elsewhere: what decides, sends or lets agents do more. */
  onlyPage(...names: MethodName[]): void {
    for (const name of names) this.ofThePage.add(name);
  }

  /** The same for one that it depends on what is sent: `refuses` true = not from there. */
  notFromDevice(name: MethodName, refuses: (params: unknown) => boolean): void {
    this.notFrom.set(name, refuses);
  }
  isOnlyHere(name: MethodName): boolean {
    return this.ofThisComputer.has(name);
  }

  /** Not from the phone or another paired device (link/methods.ts). */
  onlyHere(...names: MethodName[]): void {
    for (const name of names) this.ofThisComputer.add(name);
  }

  /** Run one request. Never throws: every failure becomes a WireError with a plain message. */
  async call(method: string, params: unknown, fromPage: boolean | (() => Promise<boolean>) = false, fromDevice = false): Promise<{ ok: true; result: unknown } | { ok: false; error: WireError }> {
    const handler = this.handlers.get(method);
    if (!handler) return { ok: false, error: { code: "bad_request", message: UNKNOWN_METHOD_MESSAGE } };
    if (this.ofThePage.has(method) && !(typeof fromPage === "function" ? await fromPage() : fromPage)) return { ok: false, error: { code: "bad_request", message: PAGE_ONLY_MESSAGE } };
    if (fromDevice && this.ofThisComputer.has(method)) return { ok: false, error: { code: "bad_request", message: HERE_ONLY_MESSAGE } };
    if (fromDevice && this.notFrom.get(method)?.(params)) return { ok: false, error: { code: "bad_request", message: HERE_ONLY_MESSAGE } };
    try {
      return { ok: true, result: await handler(params) };
    } catch (err) {
      if (err instanceof AppError) return { ok: false, error: { code: err.code, message: err.message } };
      // A bug: full detail stays in the server log, the user gets plain words.
      console.error(`method ${method} failed`, err);
      return { ok: false, error: { code: "internal", message: INTERNAL_ERROR_MESSAGE } };
    }
  }
}

/** Round-trip check for the socket layer. */
export function registerDebugMethods(registry: MethodRegistry): void {
  registry.register("debug.echo", (params) => {
    const text = (params as { text?: unknown } | null)?.text;
    if (typeof text !== "string") throw new AppError("bad_request", "The echo check needs some text to send back.");
    return { text };
  });
}
