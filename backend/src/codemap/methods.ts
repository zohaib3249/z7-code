import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CodePart, CodeUser } from "../../../shared/codemap.ts";
import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { fullName, langCounts, madeWith, mostUsed, pageRoutes, search, starts } from "./answers.ts";
import type { CodeMap } from "./codeMap.ts";
import type { Sym } from "./store.ts";
import type { View } from "./view.ts";

const MOST_CODE = 200;
const MOST_USERS = 300;

/** For the page. Agents have their tool, see tool.ts. */
export function registerCodeMapMethods(registry: MethodRegistry, map: CodeMap): void {
  const repoOf = (params: unknown) => {
    const path = textOf(fields(params).path);
    const repo = map.list().find((f) => f.path === path);
    if (!repo) throw new AppError("not_found", "This repo is not in the app any more. Go back to the list.");
    if (!repo.there) throw new AppError("conflict", "The folder of this repo is not there right now. Connect the disk it is on, or add the repo again.");
    if (!map.isOn()) throw new AppError("conflict", "The code map is switched off. Switch it on to see this.");
    return repo;
  };
  const partOf = (view: View, s: Sym): CodePart => ({ file: s.path, line: s.line, end: s.end, name: s.kind === "route" ? s.name : fullName(view, s), kind: s.kind, sign: s.sign, doc: s.doc });

  registry.register("codemap.list", () => ({ on: map.isOn(), folders: map.list() }));
  registry.register("codemap.again", (params) => {
    void map.again(repoOf(params).path).catch((err: unknown) => console.error("the code of a repo could not be read again", err));
    return {};
  });
  registry.register("codemap.get", async (params) => {
    const { path, title } = repoOf(params);
    const { view, named } = await map.view(path);
    const lines = map.store.linesOf(view.folder);
    const files = [...view.files].sort();
    const at = new Map(files.map((f, i) => [f, i]));
    return {
      title,
      path,
      at: map.list().find((f) => f.path === path)?.at ?? null,
      symbols: view.byId.size,
      languages: langCounts(view),
      madeWith: madeWith(path, named),
      starts: starts(view),
      files: files.map((f) => ({ path: f, lines: lines.get(f) ?? 0, parts: view.byFile.get(f)?.length ?? 0 })),
      links: files.flatMap((f, to) => view.importersOf(f).flatMap((by) => (at.has(by) ? [[at.get(by)!, to] as [number, number]] : []))),
      routes: [...view.routes().map((r) => ({ name: r.name, answer: r.note, file: r.path, line: r.line as number | null })), ...pageRoutes(view).map((r) => ({ name: r.route, answer: "", file: r.file, line: null }))],
      mostUsed: mostUsed(view, 30).map(({ s, files }) => ({ ...partOf(view, s), files })),
      news: map.store.news(view.folder, 60),
    };
  });
  registry.register("codemap.file", async (params) => {
    const { view } = await map.view(repoOf(params).path);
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
      uses: [...new Set(view.importsOf(file).flatMap((i) => (i.from === "=" ? [] : view.filesOf(i))))].filter((f) => f !== file).sort(),
      usedBy: view.importersOf(file),
    };
  });
  registry.register("codemap.part", async (params) => {
    const { path } = repoOf(params);
    const { view } = await map.view(path);
    const { line } = fields(params);
    const [file, name] = [textOf(fields(params).file), textOf(fields(params).name)];
    // Lines move while somebody writes above: the nearest one of that name.
    const [s] = (view.byFile.get(file) ?? []).filter((o) => (o.kind === "route" ? o.name : fullName(view, o)) === name).sort((a, b) => Math.abs(a.line - Number(line)) - Math.abs(b.line - Number(line)));
    if (!s) throw new AppError("not_found", "This is not in the code any more.");
    let code = "";
    try {
      const all = readFileSync(join(path, file), "utf8").split("\n").slice(s.line - 1, s.end);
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
  registry.register("codemap.find", async (params) => {
    const { view } = await map.view(repoOf(params).path);
    const words = textOf(fields(params).words).trim();
    return { parts: words === "" ? [] : search(view, words, 30).map((s) => partOf(view, s)) };
  });
}
