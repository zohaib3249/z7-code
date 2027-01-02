import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { extname } from "node:path";
import { Readable } from "node:stream";
import type { Hono } from "hono";
import { AppError } from "../lib/errors.ts";
import { Together } from "../lib/together.ts";
import { fields, reload, textOf } from "../skills/methods.ts";
import { system } from "../system/index.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Workflows } from "./workflows.ts";

export function registerWorkflowMethods(registry: MethodRegistry, flows: Workflows): void {
  const id = (v: unknown) => textOf(v, 200);
  /** A project, or a repo beside it, whose key holds a path. */
  const repo = (v: unknown) => textOf(v, 2_000);
  /** It names a folder too. */
  const command = (v: unknown) => {
    const text = textOf(v, 64);
    if (!/^[\w-]{8,64}$/.test(text)) throw reload();
    return text;
  };
  const maybe = (v: unknown) => (v === undefined || v === null ? undefined : textOf(v, 250));
  // Asked by every chat of a repo when a file changes; each time git is started for it.
  const looks = new Together<Awaited<ReturnType<Workflows["get"]>>>();
  registry.register("workflows.get", (p) => {
    const [projectId, branch] = [repo(fields(p).projectId), maybe(fields(p).branch)];
    return looks.run(JSON.stringify([projectId, branch ?? null]), () => flows.get(projectId, branch));
  });
  registry.register("workflows.runs", (p) => flows.runs(repo(fields(p).projectId), { file: maybe(fields(p).file), branch: maybe(fields(p).branch) }));
  registry.register("workflows.related", (p) => flows.related(id(fields(p).projectId)));
  registry.register("workflows.run", (p) => flows.run(id(fields(p).id), true));
  registry.register("workflows.log", (p) => {
    const { id: run, job, from } = fields(p);
    if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0) throw reload();
    return flows.log(id(run), textOf(job, 1_000), from);
  });
  registry.register("workflows.envs", (p) => flows.envs(repo(fields(p).projectId), textOf(fields(p).branch, 250)));
  registry.register("workflows.start", async (p) => {
    const { commandId, projectId, files, branch, event, inputs, envs } = fields(p);
    if (!Array.isArray(files) || files.length > 50 || typeof inputs !== "object" || inputs === null) throw reload();
    if (envs !== undefined && envs !== null && (!Array.isArray(envs) || envs.length > 20)) throw reload();
    const given = Object.fromEntries(Object.entries(inputs).map(([k, v]) => {
      if (typeof v !== "string") throw reload();
      if (v.length > 20_000) throw new AppError("bad_request", `What you typed for “${k}” is too long.`);
      return [k, v];
    }));
    return { ids: await flows.begin({ projectId: repo(projectId), files: files.map((f) => textOf(f, 250)), branch: textOf(branch, 250), event: maybe(event) ?? null, inputs: given, envs: Array.isArray(envs) ? envs.map((e) => textOf(e, 1_000)) : null }, "you", command(commandId)) };
  }, { pageOnly: true });
  registry.register("workflows.again", async (p) => ({ id: await flows.again(id(fields(p).id), command(fields(p).commandId)) }), { pageOnly: true });
  registry.register("workflows.stop", (p) => (flows.stopRun(id(fields(p).id)), {}), { pageOnly: true });
  registry.register("workflows.remove", (p) => (flows.remove(id(fields(p).id)), {}), { pageOnly: true });
  registry.register("workflows.removeKept", (p) => (flows.removeKept(id(fields(p).id), textOf(fields(p).name, 250)), {}), { pageOnly: true });
  registry.register("workflows.clear", (p) => ({ removed: flows.clear(repo(fields(p).projectId)) }), { pageOnly: true });
  registry.register("workflows.auto", (p) => (flows.setAuto(repo(fields(p).projectId), textOf(fields(p).file, 250), fields(p).on === true), {}), { pageOnly: true });
}

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json; charset=utf-8", md: "text/plain; charset=utf-8", markdown: "text/plain; charset=utf-8", txt: "text/plain; charset=utf-8", log: "text/plain; charset=utf-8", csv: "text/plain; charset=utf-8", xml: "text/plain; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", map: "application/json" };

/** What a run kept, as one zip. Links in it stay links, so nothing from outside comes along. */
export function registerWorkflowRoutes(app: Hono, flows: Workflows): void {
  // A file of a report it kept. A page runs in a sandbox of its own: it can't reach the app, its data or the internet, only the files beside it.
  app.get("/api/workflow-report/:run/:name/*", (c) => {
    const { run, name } = c.req.param();
    const path = decodeURIComponent(new URL(c.req.url).pathname.split("/").slice(5).join("/"));
    let file: string | null = null;
    try {
      file = flows.reportFile(decodeURIComponent(run), decodeURIComponent(name), path);
    } catch {
      // the run is not kept any more
    }
    if (file === null) return c.text("This file is not kept any more.", 404);
    const here = `http://${c.req.header("host") ?? "127.0.0.1"}`;
    const page = /\.html?$/i.test(file);
    return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream, 200, {
      "content-type": TYPES[extname(file).slice(1).toLowerCase()] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "cross-origin-resource-policy": "same-origin",
      "content-security-policy": page
        ? `default-src ${here} data: blob: 'unsafe-inline'; script-src ${here} 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'none'; form-action 'none'; base-uri ${here}; frame-ancestors 'self'; sandbox allow-scripts allow-popups allow-modals allow-downloads`
        : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    });
  });
  app.get("/api/workflow-files", (c) => {
    const name = c.req.query("name") ?? "";
    let folder: string | null = null;
    try {
      folder = flows.kept(c.req.query("run") ?? "", name);
    } catch {
      // the run is not kept any more
    }
    if (folder === null) return c.text("These files are not kept any more.", 404);
    const how = system.files.zipHere();
    const zip = spawn(how.program, how.args, { cwd: folder, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    zip.on("error", (err) => zip.stdout.destroy(err));
    c.req.raw.signal.addEventListener("abort", () => zip.kill());
    return c.body(Readable.toWeb(zip.stdout) as ReadableStream, 200, { "content-type": "application/zip", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}.zip`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
  });
}
