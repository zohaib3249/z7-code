import { hash } from "node:crypto";
import { askedPath } from "./paths.ts";
import type { ReadFile } from "./types.ts";

// Files with a script, a page and its looks in one: Vue, Svelte, Astro. And notebooks.

export interface SoleFile {
  grammar: "typescript" | "tsx";
  /** Only the script, each line where it was. */
  script: string;
  finish(file: ReadFile): ReadFile;
}

const OWN = /^(Fragment|Teleport|Suspense|KeepAlive|Transition|TransitionGroup|Component|Slot|Template|RouterView)$/;
const pascal = (tag: string) => tag.split("-").map((p) => p.slice(0, 1).toUpperCase() + p.slice(1)).join("");

export function soleFile(text: string, lang: "vue" | "svelte" | "astro", name: string): SoleFile {
  const blank = (t: string) => t.replace(/[^\n]/g, " ");
  let script = "";
  let page = "";
  let at = 0;
  const take = (from: number, to: number) => {
    script += blank(text.slice(at, from)) + text.slice(from, to);
    page += text.slice(at, from) + blank(text.slice(from, to));
    at = to;
  };
  const front = lang === "astro" ? /^\s*---\n([\s\S]*?)\n---/.exec(text) : null;
  if (front) take(front[0].indexOf("---") + 3, front[0].length - 3);
  for (const m of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/g)) if (m.index >= at) take(m.index + m[1]!.length, m.index + m[1]!.length + m[2]!.length);
  script += blank(text.slice(at));
  page = (page + text.slice(at)).replace(/<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, blank);
  return {
    grammar: /<script\b[^>]*lang=["'][jt]sx/.test(text) ? "tsx" : "typescript",
    script,
    finish: (file) => {
      const component = name.replace(/\.\w+$/, "").replace(/^index$/, "Index").replace(/^\[+\.*([\w-]+)\]+$/, "$1");
      const said = /^\s*<!--([\s\S]*?)-->/.exec(text)?.[1]?.trim() ?? "";
      const lines = file.lines;
      const shift = (n: number | null) => (n === null ? 0 : n + 1);
      const symbols: ReadFile["symbols"] = [{ name: /^[a-z]/.test(component) && lang === "vue" ? pascal(component) : component, kind: "component", parent: null, line: 1, end: Math.max(1, lines), sign: `<${component}>`, doc: said || file.doc, open: true, sum: hash("md5", text, "hex").slice(0, 12), note: "", group: "" }];
      // What stands in it is of this component.
      for (const s of file.symbols) if (!(s.name === "default" && s.kind === "constant")) symbols.push({ ...s, parent: shift(s.parent) });
        else symbols.push({ ...s, parent: 0 });
      const uses: ReadFile["uses"] = file.uses.map((u) => ({ ...u, by: shift(u.by) }));
      const seen = new Set<string>();
      const lineOf = (i: number) => page.slice(0, i).split("\n").length;
      for (const m of page.matchAll(/<([A-Z][\w.]*|[a-z]+(?:-[a-z0-9]+)+)[\s/>]/g)) {
        const tag = m[1]!.includes("-") ? pascal(m[1]!) : m[1]!.split(".")[0]!;
        if (OWN.test(tag) || seen.has(tag)) continue;
        seen.add(tag);
        uses.push({ by: 0, how: "shows", name: tag, line: lineOf(m.index), on: "" });
      }
      // {{ total(x) }}, @click="save", on:click={save}
      for (const m of page.matchAll(/(?:\{\{?([^{}]+)\}?\}|(?:@|v-on:|:|v-[\w-]+:?)[\w.-]*="([^"]+)")/g)) for (const id of (m[1] ?? m[2] ?? "").matchAll(/(?<![\w.'"])([a-zA-Z_$][\w$]*)(\s*\()?/g)) {
        const key = `:${id[1]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uses.push({ by: 0, how: id[2] ? "calls" : "names", name: id[1]!, line: lineOf(m.index), on: "" });
      }
      for (const m of page.matchAll(/\b(?:href|to|action)=(?:"(\/[^"{}]*)"|\{[`'"](\/[^`'"]*)[`'"]\})/g)) {
        const path = askedPath((m[1] ?? m[2] ?? "").replace(/\$\{[^}]*\}/g, "{}"));
        if (path) uses.push({ by: 0, how: "asks", name: path, line: lineOf(m.index), on: "PAGE" });
      }
      const component0 = symbols[0]!.name;
      return { ...file, symbols, uses, joins: file.joins.map((j) => ({ ...j, by: shift(j.by) })), shapes: file.shapes.map((x) => ({ ...x, by: shift(x.by) })), reads: [...file.reads.map((r) => ({ ...r, by: shift(r.by) })), { by: 0, names: [...new Set([...page.matchAll(/\.([A-Za-z_]\w*)|\[["'](\w+)["']\]/g)].map((m) => (m[1] ?? m[2])!))] }], imports: [...file.imports.filter((i) => i.as !== "default"), { from: "=", name: component0, as: "default", line: 1, out: true }] };
    },
  };
}

/** The code of a file as text. A notebook is its cells of code, one after the other. */
export function plainCode(path: string, text: string): string {
  if (!path.endsWith(".ipynb")) return text;
  try {
    const { cells = [] } = JSON.parse(text) as { cells?: { cell_type?: string; source?: string | string[] }[] };
    return cells.flatMap((c, i) => (c.cell_type !== "code" ? [] : [`# Cell ${i + 1}\n${(Array.isArray(c.source) ? c.source.join("") : (c.source ?? "")).replace(/^(\s*)([%!?].*)$/gm, "$1# $2")}`])).join("\n\n");
  } catch {
    return "";
  }
}
