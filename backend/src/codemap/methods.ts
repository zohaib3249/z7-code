import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CodeMapPlace, CodePart, CodeUser } from "../../../shared/codemap.ts";
import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { answerOf, apiText, fullName, langCounts, madeWith, mostUsed, search, starts } from "./answers.ts";
import type { CodeMap } from "./codeMap.ts";
import { groupsOf } from "./groups.ts";
import type { Sym } from "./store.ts";
import { plainCode } from "./sole.ts";
import type { View } from "./view.ts";

const PLACES_MS = 5_000;
const MOST_CODE = 200;
const MOST_USERS = 300;

/** For the page. Agents have their tool, see tool.ts. */
export function registerCodeMapMethods(registry: MethodRegistry, map: CodeMap, places: (threadId: string) => Promise<CodeMapPlace[]>): void {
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
  const partOf = (view: View, s: Sym): CodePart => ({ file: s.path, line: s.line, end: s.end, name: s.kind === "route" ? s.name : fullName(view, s), kind: s.kind, sign: s.kind === "route" ? view.apisOf(s).map(apiText).join("\n") || s.name : s.sign, doc: s.doc });

  registry.register("codemap.places", async (params) => {
    known.delete(textOf(fields(params).threadId));
    return { on: map.isOn(), places: await placesFor(textOf(fields(params).threadId)) };
  });
  registry.register("codemap.again", async (params) => {
    void map.again(await folderOf(params)).catch((err: unknown) => console.error("the code of a repo could not be read again", err));
    return {};
  });
  registry.register("codemap.get", async (params) => {
    const path = await folderOf(params);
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
      apis: view.apis().map((a) => ({ verb: a.verb, path: a.path, page: a.page, answer: a.handlers.length === 1 ? fullName(view, a.handlers[0]!) : answerOf(a), file: a.file, line: a.line, name: a.s === null ? null : a.s.kind === "route" ? a.s.name : fullName(view, a.s), users: a.users.length })),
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
    return { parts: words === "" ? [] : search(view, words, 30).map((s) => partOf(view, s)) };
  });
}
