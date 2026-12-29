import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CodeLinkChoice, CodeMapPlace, CodePart, CodeUser } from "../../../shared/codemap.ts";
import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { answerOf, apiText, fullName, langCounts, madeWith, mostUsed, starts } from "./answers.ts";
import { shortShape, wasteOf } from "./apiAnswers.ts";
import type { CodeMap } from "./codeMap.ts";
import { type Spot, type World, worldOf } from "./flow.ts";
import { groupsOf } from "./groups.ts";
import { search } from "./search.ts";
import { fieldsText } from "./shape.ts";
import type { Sym } from "./store.ts";
import { plainCode } from "./sole.ts";
import type { MapPlace } from "./tool.ts";
import type { View } from "./view.ts";

const PLACES_MS = 5_000;
const MOST_CODE = 200;
const MOST_USERS = 300;

export interface MapPlaces {
  places(threadId: string): Promise<CodeMapPlace[]>;
  /** The folders its pages and APIs are read together with. */
  linked(threadId: string, folder: string): MapPlace[];
  choices(places: readonly CodeMapPlace[]): CodeLinkChoice[];
  link(folder: string, to: string | null): void;
}

/** For the page. Agents have their tool, see tool.ts. */
export function registerCodeMapMethods(registry: MethodRegistry, map: CodeMap, { places, linked, choices, link }: MapPlaces): void {
  const known = new Map<string, { at: number; places: Promise<CodeMapPlace[]> }>();
  /** Asked anew every few seconds: a page asks for many things at once. */
  const placesFor = (threadId: string) => {
    const old = known.get(threadId);
    if (old && Date.now() - old.at < PLACES_MS) return old.places;
    const now = { at: Date.now(), places: places(threadId) };
    now.places.catch(() => known.delete(threadId));
    known.set(threadId, now);
    for (const [id, k] of known) if (Date.now() - k.at > 60_000) known.delete(id);
    return now.places;
  };
  const folderOf = async (params: unknown): Promise<string> => {
    const path = textOf(fields(params).path);
    if (!(await placesFor(textOf(fields(params).threadId))).some((p) => p.path === path)) throw new AppError("not_found", "This folder is not there any more. Pick another one from the list.");
    if (!map.isOn()) throw new AppError("conflict", "The code map is switched off. Switch it on to see this.");
    return path;
  };
  const worldFor = async (params: unknown): Promise<World> => {
    const folder = await folderOf(params);
    const { view } = await map.view(folder, true);
    const spots: Spot[] = [];
    // One that can't be read now is left out: the page of this folder is there all the same.
    for (const p of linked(textOf(fields(params).threadId), folder)) await map.view(p.folder, true).then((v) => spots.push({ ...p, view: v.view }), (err: unknown) => (err instanceof AppError ? null : Promise.reject(err)));
    return worldOf({ title: (await placesFor(textOf(fields(params).threadId))).find((p) => p.path === folder)?.repo ?? "", folder, view }, spots);
  };
  const partOf = (view: View, s: Sym): CodePart => ({ file: s.path, line: s.line, end: s.end, name: s.kind === "route" ? s.name : fullName(view, s), kind: s.kind, sign: s.kind === "route" ? view.apisOf(s).map(apiText).join("\n") || s.name : s.sign, doc: s.doc });

  registry.register("codemap.places", async (params) => {
    known.delete(textOf(fields(params).threadId));
    const all = await placesFor(textOf(fields(params).threadId));
    return { on: map.isOn(), places: all, choices: choices(all) };
  });
  registry.register("codemap.link", async (params) => {
    const path = await folderOf(params);
    const { to } = fields(params);
    const threadId = textOf(fields(params).threadId);
    if (to !== null && (to === path || !choices(await placesFor(threadId)).some((c) => c.path === to))) throw new AppError("not_found", "This folder is not there any more. Pick another one from the list.");
    link(path, to as string | null);
    known.clear();
    return {};
  });
  registry.register("codemap.api", async (params) => {
    const world = await worldFor(params);
    const given = fields(params);
    const { view } = world.here;
    const api = view.apis().find((a) => a.path === given.address && a.verb === given.verb && a.file === given.file && a.line === given.line) ?? view.apis().find((a) => a.path === given.address && a.verb === given.verb);
    if (!api) throw new AppError("not_found", "This address is not in the code any more.");
    const repoOf = (spot: Spot) => (spot === world.here ? null : spot.title);
    const page = api.page ? world.pages().find((p) => p.api === api) : undefined;
    return {
      data: view.data.forApi(api).map((d) => ({ verb: d.verb, query: fieldsText(d.query, { given: true }), takes: d.takes ? shortShape(d.takes, false) : "", gives: d.gives.map((g) => shortShape(g, true)), ...world.spare({ spot: world.here, api }, d) })),
      users: world.usersOf(api).slice(0, 60).map(({ spot, use }) => ({ repo: repoOf(spot), file: use.path, line: use.line, name: use.by === null ? null : fullName(spot.view, spot.view.byId.get(use.by)!) })),
      pages: [...new Set(world.pagesOf(api).map((p) => p.path))],
      asks: (page?.asks ?? []).map(({ hit, by }) => ({ repo: repoOf(hit.spot), verb: hit.api.verb, path: hit.api.path, by: by ? fullName(world.here.view, by) : "" })),
      unknown: (page?.unknown ?? []).filter((u) => !u.includes("@")),
    };
  });
  registry.register("codemap.unread", async (params) => {
    const world = await worldFor(params);
    const at = new Map(world.here.view.apis().map((a, i) => [a, i]));
    return { apis: wasteOf(world).fields.flatMap((f) => (f.nobody.length > 0 && at.has(f.hit.api) ? [{ api: at.get(f.hit.api)!, fields: f.nobody }] : [])) };
  });
  registry.register("codemap.again", async (params) => {
    void map.again(await folderOf(params)).catch((err: unknown) => console.error("the code of a repo could not be read again", err));
    return {};
  });
  registry.register("codemap.get", async (params) => {
    const path = await folderOf(params);
    const world = await worldFor(params);
    const { view, named } = await map.view(path, true);
    const lines = map.store.linesOf(view.folder);
    const files = [...view.files].sort();
    const at = new Map(files.map((f, i) => [f, i]));
    return {
      path,
      at: map.changedAt(path),
      symbols: view.byId.size,
      languages: langCounts(view),
      madeWith: madeWith(path, named),
      starts: starts(view),
      files: files.map((f) => ({ path: f, lines: lines.get(f) ?? 0, parts: view.byFile.get(f)?.length ?? 0 })),
      links: files.flatMap((f, to) => view.importersOf(f).flatMap((by) => (at.has(by) ? [[at.get(by)!, to] as [number, number]] : []))),
      asks: view.askLinks().flatMap(([by, to]) => (at.has(by) && at.has(to) ? [[at.get(by)!, at.get(to)!] as [number, number]] : [])),
      apis: view.apis().map((a) => ({ verb: a.verb, path: a.path, page: a.page, answer: a.handlers.length === 1 ? fullName(view, a.handlers[0]!) : answerOf(a), file: a.file, line: a.line, name: a.s === null ? null : a.s.kind === "route" ? a.s.name : fullName(view, a.s), users: world.usersOf(a).length })),
      groups: groupsOf(view).map(({ name, all }) => ({ name, count: all.length })),
      mostUsed: mostUsed(view, 30).map(({ s, files }) => ({ ...partOf(view, s), files })),
      news: map.store.news(view.folder, 60),
    };
  });
  registry.register("codemap.file", async (params) => {
    const { view } = await map.view(await folderOf(params), true);
    const file = textOf(fields(params).file);
    if (!view.files.has(file)) throw new AppError("not_found", "This file is not there any more.");
    const deep = (s: Sym) => {
      let n = 0;
      for (let p = s.parent; p !== null; p = view.byId.get(p)?.parent ?? null) n++;
      return n;
    };
    return {
      doc: view.docOf(file),
      parts: [...(view.byFile.get(file) ?? [])].sort((a, b) => a.line - b.line || b.end - a.end).map((s) => ({ ...partOf(view, s), deep: deep(s) })),
      uses: view.usedFiles(file),
      usedBy: view.importersOf(file),
    };
  });
  registry.register("codemap.part", async (params) => {
    const path = await folderOf(params);
    const { view } = await map.view(path, true);
    const { line } = fields(params);
    const [file, name] = [textOf(fields(params).file), textOf(fields(params).name)];
    // Lines move while somebody writes above: the nearest one of that name.
    const [s] = (view.byFile.get(file) ?? []).filter((o) => (o.kind === "route" ? o.name : fullName(view, o)) === name).sort((a, b) => Math.abs(a.line - Number(line)) - Math.abs(b.line - Number(line)));
    if (!s) throw new AppError("not_found", "This is not in the code any more.");
    let code = "";
    try {
      const all = plainCode(file, readFileSync(join(path, file), "utf8")).split("\n").slice(s.line - 1, s.end);
      code = `${all.slice(0, MOST_CODE).join("\n")}${all.length > MOST_CODE ? `\n… ${all.length - MOST_CODE} more lines` : ""}`;
    } catch { /* deleted just now */ }
    const users = new Map<string, CodeUser>();
    for (const { use, sure } of view.usersOf(s)) {
      const key = `${use.path}:${use.by}:${sure}`;
      const one = users.get(key);
      const by = use.by === null ? undefined : view.byId.get(use.by);
      if (one) {
        if (!one.lines.includes(use.line)) one.lines.push(use.line);
        if (use.how !== "names") one.how = use.how;
      } else if (users.size < MOST_USERS) users.set(key, { file: use.path, lines: [use.line], by: by ? partOf(view, by) : null, how: use.how, sure });
    }
    return { part: partOf(view, s), code, users: [...users.values()], uses: view.usedBy(s).slice(0, 60).map((u) => partOf(view, u)) };
  });
  registry.register("codemap.group", async (params) => {
    const { view } = await map.view(await folderOf(params), true);
    const name = textOf(fields(params).name);
    return { parts: (groupsOf(view).find((g) => g.name === name)?.all ?? []).slice(0, 500).map((s) => partOf(view, s)) };
  });
  registry.register("codemap.find", async (params) => {
    const { view } = await map.view(await folderOf(params), true);
    const words = textOf(fields(params).words).trim();
    return { parts: words === "" ? [] : search(view, words, 30).map((f) => partOf(view, f.s)) };
  });
}
