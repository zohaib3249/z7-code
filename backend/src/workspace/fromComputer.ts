import type { Hono } from "hono";
import { AppError } from "../lib/errors.ts";
import { pageCheck } from "../ws/route.ts";
import type { Editing } from "./editing.ts";

/** A file the user drops or pastes into the list of a chat. A plain request, so it can be of any size. */
export function registerEditingRoutes(app: Hono, editing: Editing): void {
  app.put("/api/code-file", async (c) => {
    if (!(await pageCheck(c)())) return c.json({ message: "Only the page of Z7 Code may do this." }, 403);
    try {
      const body = (c.req.raw.body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>;
      await editing.take(c.req.query("chat") ?? "", c.req.query("path") ?? "", body, c.req.raw.signal);
      return c.json({ ok: true });
    } catch (err) {
      if (!(err instanceof AppError)) console.error("a file could not be added", err);
      return c.json({ message: err instanceof AppError ? err.message : "This file could not be added. Try again." }, 409);
    }
  });
}
