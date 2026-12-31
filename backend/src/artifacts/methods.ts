import type { Hono } from "hono";
import type { ChatStore } from "../chats/store.ts";
import { AppError } from "../lib/errors.ts";
import { quote } from "../lib/quote.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import type { Work } from "../workspace/work.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { type Artifacts, MAX_TEXT } from "./artifacts.ts";
import { compileComponent } from "./component.ts";

export interface ArtifactDeps {
  artifacts: Artifacts;
  chats: ChatStore;
  runs: Pick<RunManager, "dispatch">;
  work: Pick<Work, "editing">;
  /** The server pages are shown from. Null = it is not running. */
  framePort: () => number | null;
}

const number = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw reload();
  return v;
};
const base64 = (v: unknown, max: number): Buffer => {
  if (typeof v !== "string" || v.length > max || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) throw reload();
  return Buffer.from(v, "base64");
};

export function registerArtifactMethods(registry: MethodRegistry, { artifacts, chats, runs, work, framePort }: ArtifactDeps): void {
  const id = (v: unknown) => textOf(v, 200);
  const nothing = (work: unknown) => (void work, {});
  registry.register("artifacts.list", (p) => {
    const { threadId, deleted } = fields(p);
    return { artifacts: artifacts.list({ deleted: deleted === true, ...(threadId === null || threadId === undefined ? {} : { threadId: id(threadId) }) }) };
  });
  registry.register("artifacts.get", (p) => artifacts.get(id(fields(p).id), fields(p).version === null ? null : number(fields(p).version)));
  registry.register("artifacts.files", (p) => ({ files: artifacts.files(id(fields(p).id), number(fields(p).version)) }));
  registry.register("artifacts.writing", (p) => ({ writing: artifacts.nowWriting(id(fields(p).threadId)) }));
  registry.register("artifacts.writingText", (p) => {
    const { threadId, callId, turn, from } = fields(p);
    if (typeof from !== "number" || !Number.isInteger(from) || from < 0) throw reload();
    return { more: artifacts.writingText(id(threadId), id(callId), turn === 0 ? 0 : number(turn), from) };
  });
  registry.register("artifacts.page", (p) => {
    const { artifact, text } = artifacts.get(id(fields(p).id), number(fields(p).version));
    if (artifact.kind !== "component") throw reload();
    return compileComponent(text);
  });
  registry.register("artifacts.frame", () => {
    const port = framePort();
    if (port === null) throw new AppError("internal", "The closed frame for artifacts is not running. Restart Z7 Code.");
    return { port };
  });
  registry.register("artifacts.save", (p) => {
    const { text, base, over, commandId } = fields(p);
    return artifacts.save(id(fields(p).id), { text: textOf(text, MAX_TEXT), base: number(base), over: over === true, commandId: id(commandId) });
  });
  registry.register("artifacts.goBack", (p) => artifacts.goBack(id(fields(p).id), number(fields(p).version), id(fields(p).commandId)));
  registry.register("artifacts.rename", (p) => nothing(artifacts.rename(id(fields(p).id), textOf(fields(p).title))));
  registry.register("artifacts.pin", (p) => nothing(artifacts.pin(id(fields(p).id), fields(p).on === true)));
  registry.register("artifacts.remove", (p) => nothing(artifacts.remove(id(fields(p).id))));
  registry.register("artifacts.bringBack", (p) => nothing(artifacts.bringBack(id(fields(p).id))));
  registry.register("artifacts.keepPicture", (p) => {
    const { version, dark, data } = fields(p);
    return nothing(artifacts.keepPicture(id(fields(p).id), { version: number(version), dark: dark === true, bytes: base64(data, 600_000) }));
  });
  registry.register("artifacts.kept", (p) => ({ kept: JSON.parse(artifacts.kept(id(fields(p).id)) ?? "{}") as Record<string, string> }));
  registry.register("artifacts.keep", (p) => {
    const kept = Object.entries(fields(fields(p).kept));
    if (kept.some(([, v]) => typeof v !== "string")) throw reload();
    return nothing(artifacts.keep(id(fields(p).id), Object.fromEntries(kept) as Record<string, string>));
  });
  registry.register("artifacts.toRepo", (p) => {
    const { threadId, path, data } = fields(p);
    work.editing.add(id(threadId), textOf(path, 1_000), base64(data, 30_000_000));
    return {};
  });
  registry.register("artifacts.comment", async (p) => {
    const { threadId, version, spot, text, commandId } = fields(p);
    const { artifact } = artifacts.get(id(fields(p).id), number(version));
    const said = textOf(text, 20_000).trim();
    if (said === "") throw new AppError("bad_request", "Write what should change.");
    const thread = chats.getThread(id(threadId));
    if (!thread || thread.deletedAt !== null) throw new AppError("not_found", "This chat was deleted. Start a new one and ask there.");
    const place = spot === null || spot === undefined ? null : { what: textOf(fields(spot).what, 200), text: textOf(fields(spot).text, 4_000) };
    // What stands in an artifact can come from anywhere; it is quoted like all of that.
    await runs.dispatch({
      commandId: id(commandId),
      threadId: thread.id,
      text: [`About the artifact “${artifact.title}”, version ${number(version)}${place ? `, at ${place.what}` : ""}:`, said, ...(place && place.text !== "" ? [quote("place", place.text)] : [])].join("\n\n"),
    });
    return {};
  });
  // An agent in a chat can run commands; what the user changes must come from the page.
  registry.onlyPage("artifacts.save", "artifacts.keep", "artifacts.goBack", "artifacts.remove", "artifacts.toRepo", "artifacts.comment");
}

export function registerArtifactRoutes(app: Hono, artifacts: Artifacts): void {
  app.get("/api/artifact-picture/:id", (c) => {
    const found = artifacts.picture(c.req.param("id"), c.req.query("dark") === "1");
    if (!found) return c.text("There is no picture of it.", 404);
    return c.body(new Uint8Array(found.bytes), 200, { "content-type": "image/png", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "same-site", "cache-control": "private, max-age=86400", etag: `"${found.tag}"` });
  });
}
