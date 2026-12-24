import type { Hono } from "hono";
import type { MeetingPart } from "../../../shared/meeting.ts";
import { type Google, SIGNED_IN } from "../google/google.ts";
import { AppError } from "../lib/errors.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { Slack } from "../slack/slack.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Contexts } from "./contexts.ts";
import { readMeeting } from "./meeting.ts";
import type { ContextWhat } from "./types.ts";

const MAX_FILE = 10 * 1024 * 1024;

function partOf(value: unknown): MeetingPart {
  const { people, from, to } = fields(value);
  const time = (v: unknown) => {
    if (v !== null && (typeof v !== "number" || !(v >= 0))) throw reload();
    return v;
  };
  if (people !== null && !Array.isArray(people)) throw reload();
  return { people: people === null ? null : people.map((p) => textOf(p)), from: time(from), to: time(to) };
}

/** Everything here is for the user's own page: an agent only gets what they added. */
export function registerContextMethods(registry: MethodRegistry, { contexts, slack, google, port }: { contexts: Contexts; slack: Slack; google: Google; /** Where Google sends the user back to. */ port: () => number }): void {
  registry.register("contexts.list", (params) => ({ contexts: contexts.list(textOf(fields(params).search, 300)) }));
  registry.register("contexts.get", (params) => contexts.get(textOf(fields(params).id)));
  registry.register("contexts.rename", (params) => {
    contexts.rename(textOf(fields(params).id), textOf(fields(params).title));
    return {};
  });
  registry.register("contexts.remove", (params) => {
    contexts.remove(textOf(fields(params).id));
    return {};
  });
  registry.register("contexts.attach", (params) => {
    const { id, title, part, what } = fields(params);
    if (!Array.isArray(what) || what.some((w) => w !== "all" && w !== "summary")) throw reload();
    return { files: contexts.attach(textOf(id), { title: textOf(title), part: partOf(part), what: what as ContextWhat[] }) };
  });
  registry.register("contexts.sum", (params) => {
    contexts.sum(textOf(fields(params).id), textOf(fields(params).commandId));
    return {};
  });

  registry.register("meeting.read", (params) => {
    const { name, data, text } = fields(params);
    const file = textOf(name);
    if (text !== undefined) return { id: contexts.keepMeeting(readMeeting("", textOf(text, 2_000_000)), { place: "Pasted text", link: null }) };
    if (typeof data !== "string") throw reload();
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > MAX_FILE) throw new AppError("bad_request", "This file is too big to be a transcript. Copy the part you need and paste it.");
    return { id: contexts.keepMeeting(readMeeting(file, bytes), { place: file, link: null }) };
  });

  registry.register("slack.get", () => slack.view());
  registry.register("slack.connect", (params) => slack.connect(textOf(fields(params).token, 2_000)));
  registry.register("slack.disconnect", () => slack.disconnect());
  registry.register("slack.check", () => slack.checkNow());
  registry.register("slack.channels", async (params) => ({ channels: await slack.channels(textOf(fields(params).text, 100)) }));
  registry.register("slack.search", async (params) => ({ found: await slack.search(textOf(fields(params).text, 300)) }));
  registry.register("slack.read", async (params) => {
    const { link, channel, since, until } = fields(params);
    return { id: contexts.keepSlack(await slack.read(link !== undefined ? { link: textOf(link, 1_000) } : { channel: textOf(channel), since: textOf(since), until: until === null ? null : textOf(until) })) };
  });

  registry.register("google.get", () => google.view());
  registry.register("google.start", (params) => {
    const { clientId, secret } = fields(params);
    return google.start(clientId === null ? null : { clientId: textOf(clientId), secret: textOf(secret) }, port());
  });
  registry.register("google.disconnect", () => google.disconnect());
  registry.register("google.check", () => google.checkNow());
  registry.register("google.transcripts", (params) => {
    const { next } = fields(params);
    return google.list(next === null ? null : textOf(next, 2_000));
  });
  registry.register("google.read", async (params) => {
    const { link, ...meeting } = await google.read(textOf(fields(params).id));
    return { id: contexts.keepMeeting(meeting, { place: "Google Meet", link }) };
  });
  registry.onlyPage(
    "contexts.list", "contexts.get", "contexts.rename", "contexts.remove", "contexts.attach", "contexts.sum", "meeting.read",
    "slack.get", "slack.connect", "slack.disconnect", "slack.check", "slack.channels", "slack.search", "slack.read",
    "google.get", "google.start", "google.disconnect", "google.check", "google.transcripts", "google.read",
  );
}

/** Where the browser lands after Google's sign-in page. */
export function registerGoogleRoute(app: Hono, google: Google): void {
  app.get(SIGNED_IN, async (c) => {
    let [title, text] = ["Google is connected", "You can close this page and go back to Z7 Code."];
    try {
      await google.signedIn(new URL(c.req.url).searchParams);
    } catch (err) {
      if (!(err instanceof AppError)) console.error("the Google sign-in failed", err);
      [title, text] = ["Google is not ready yet", err instanceof AppError ? err.message : "Something went wrong. Go back to Z7 Code and try again."];
    }
    c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
    c.header("referrer-policy", "no-referrer");
    c.header("cache-control", "no-store");
    // Both texts are our own.
    return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;padding:24px;text-align:center}h1{font-size:22px}p{max-width:44ch}</style><h1>${title}</h1><p>${text}</p></html>`);
  });
}
