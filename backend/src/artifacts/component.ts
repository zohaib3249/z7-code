import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { type Plugin, rolldown } from "rolldown";
import { compile } from "tailwindcss";
import { NAMED, own, PLAIN, THEME } from "./colours.ts";

// An artifact made of a React component. It is turned into a page here, on this computer, and never run here: only the
// closed frame does that. Nothing it names is read from the disk; it may use the five sets of parts below, which are
// in the frame already as one script made from frontend/src/kit.

const frontend = join(import.meta.dirname, "../../../frontend");
const kit = (name: string) => join(frontend, "src/kit", name);
const require = createRequire(import.meta.url);
const ofFrontend = createRequire(join(frontend, "package.json"));

export interface Mistake {
  text: string;
  /** In the text of the artifact. */
  line: number | null;
}
export type Compiled = { html: string; mistakes: [] } | { html: null; mistakes: Mistake[] };

/** Longer ones hold their data in the text, where it does not belong. */
const MAX = 1_000_000;
const KEEP = 60;
// Without a zero in front: those have no source map.
const TEXT = "/artifact.tsx";
const MISSING = "\0missing";
const JSX = "react/jsx-dev-runtime";

const exportsOf = (file: string) => [...readFileSync(kit(file), "utf8").matchAll(/^export (?:function|const|class) (\w+)/gm)].map((m) => m[1]!);
/** What can be imported, with every name in it. Said to agents as well. */
export const PARTS = { ui: exportsOf("ui.tsx"), charts: exportsOf("charts.tsx"), diagrams: exportsOf("diagrams.tsx"), icons: exportsOf("icons.tsx") };
const REACT = Object.keys(ofFrontend("react") as object).filter((n) => /^[A-Za-z]\w*$/.test(n));
const names = (from: string, all: string[]) => `const M = Kit.${from};\nexport default M;\nexport const { ${all.join(", ")} } = M;`;
const MODULES: Record<string, string> = { react: names("react", REACT), [JSX]: names("jsx", ["jsxDEV", "Fragment"]), ui: names("ui", PARTS.ui), charts: names("charts", PARTS.charts), diagrams: names("diagrams", PARTS.diagrams), icons: names("icons", PARTS.icons) };
// Agents know this one by heart, and its names are the same.
const ALSO: Record<string, string> = { "lucide-react": "icons" };

const once = new Map<string, Promise<Compiled>>();
export function compileComponent(text: string): Promise<Compiled> {
  const key = createHash("sha256").update(text).digest("hex");
  let made = once.get(key);
  if (made) once.delete(key);
  else made = make(text);
  once.set(key, made);
  // What went wrong here and not in the text is tried again.
  made.catch(() => once.delete(key));
  if (once.size > KEEP) once.delete(once.keys().next().value!);
  return made;
}

async function make(text: string): Promise<Compiled> {
  const wrong = (...mistakes: Mistake[]): Compiled => ({ html: null, mistakes });
  if (text.length > MAX) return wrong({ text: "It is too long for a page: 1 million letters is the most. Give the data along as a file, and read it with useRows.", line: null });
  const refused: Mistake[] = [];
  const plugin: Plugin = {
    name: "artifact",
    resolveId(name) {
      if (name === TEXT) return TEXT;
      const known = ALSO[name] ?? name;
      if (Object.hasOwn(MODULES, known)) return `\0${known}`;
      if (!refused.some((r) => r.text.startsWith(`“${name}”`))) refused.push({ text: `“${name}” can't be used here: only “react”, “ui”, “charts”, “diagrams” and “icons” can be imported.`, line: lineOf(text, name) });
      return MISSING;
    },
    load: (id) => (id === TEXT ? { code: text, moduleType: "tsx" } : { code: id === MISSING ? "export default null" : MODULES[id.slice(1)]!, moduleType: "js" }),
  };
  let code: string;
  let lines: [number, number][][];
  try {
    await using bundle = await rolldown({ input: TEXT, plugins: [plugin], logLevel: "silent", transform: { jsx: { runtime: "automatic", development: true, importSource: "react" } } });
    const { output } = await bundle.generate({ format: "iife", name: "__artifact", exports: "named", sourcemap: "hidden", codeSplitting: false });
    if (refused.length > 0) return wrong(...refused);
    const [chunk] = output;
    if (!chunk.exports.includes("default")) return wrong({ text: "It does not say what to show. The page has to be the default export: export default function Page() { … }", line: null });
    code = chunk.code;
    const at = chunk.map!.sources.findIndex((s) => s?.includes("artifact.tsx"));
    lines = linesOf(chunk.map!.mappings, at);
  } catch (err) {
    const all = (err as { errors?: { code?: string; message: string; loc?: { line: number } }[] }).errors;
    if (!Array.isArray(all) || all.length === 0) throw err;
    return wrong(...refused, ...all.filter((e) => !e.message.includes(`"\\0missing"`)).slice(0, 5).map((e) => ({ text: plain(e.code, e.message), line: e.loc?.line ?? null })));
  }
  const css = await styleFor(text);
  // The words of the script are read as text and run by name; neither can end the script it stands in.
  const safe = code.replace(/<(?=\/script)/gi, "\\x3c").replace(/<!--/g, "\\x3c!--");
  // Mermaid is big, so it only comes along when something is drawn with it.
  const mermaid = /\bDiagram\b/.test(text) && /["']diagrams["']/.test(text) ? `<script src="/lib/mermaid.js" crossorigin></script>` : "";
  return { html: `<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/gi, "<\\/style")}</style><div id="root"></div>${mermaid}<script src="/lib/kit.js" crossorigin></script><script type="text/plain" id="code">${safe}</script><script>Kit.start(${JSON.stringify(lines)})</script>`, mistakes: [] };
}

function lineOf(text: string, name: string): number | null {
  const at = text.search(new RegExp(`["'\`]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`));
  return at === -1 ? null : text.slice(0, at).split("\n").length;
}

function plain(code: string | undefined, message: string): string {
  const [first = ""] = message.replace(/^\[\w+\]\s*/, "").split("\n");
  const missing = /^"(.+?)" is not exported by "\\0(\w+)/.exec(first);
  if (code === "MISSING_EXPORT" && missing) {
    const all = missing[2] === "react" ? null : PARTS[missing[2] as keyof typeof PARTS];
    return `There is no “${missing[1]}” in “${missing[2]}”.${all ? ` There is: ${all.join(", ")}.` : ""}`;
  }
  return first.slice(0, 400);
}

const SIGNS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** From a source map only what is needed: for every line of the script, where a line of the text begins. */
export function linesOf(mappings: string, wanted: number): [number, number][][] {
  let [source, line] = [0, 0];
  return mappings.split(";").map((part) => {
    let column = 0;
    const out: [number, number][] = [];
    for (const piece of part === "" ? [] : part.split(",")) {
      const numbers: number[] = [];
      let [value, shift] = [0, 0];
      for (const sign of piece) {
        const n = SIGNS.indexOf(sign);
        value |= (n & 31) << shift;
        shift += 5;
        if (n & 32) continue;
        numbers.push(value & 1 ? -(value >> 1) : value >> 1);
        [value, shift] = [0, 0];
      }
      column += numbers[0] ?? 0;
      if (numbers.length < 4) continue;
      source += numbers[1]!;
      line += numbers[2]!;
      if (source === wanted && out.at(-1)?.[1] !== line + 1) out.push([column, line + 1]);
    }
    return out;
  });
}

// ---------- the look ----------

const words = (text: string) => text.split(/[\s"'`<>{};]+/).filter((w) => w.length > 1 && w.length < 200);
let base: { css: string; words: string[] } | null = null;

/** The app's names for colours, and a look for plain elements after Tailwind took theirs away. */
function look() {
  if (base) return base;
  const css = `@import "tailwindcss";
@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));
${THEME}
${NAMED}
@layer base { ${PLAIN} }`;
  return (base = { css, words: ["ui.tsx", "charts.tsx", "diagrams.tsx", "icons.tsx", "index.tsx"].flatMap((f) => words(readFileSync(kit(f), "utf8"))) });
}

async function styleFor(text: string): Promise<string> {
  const { css, words: always } = look();
  const { build } = await compile(css, { loadStylesheet: async (id, from) => ({ path: "tailwindcss/index.css", base: from, content: id === "tailwindcss" ? readFileSync(require.resolve("tailwindcss/index.css"), "utf8") : "" }) });
  return build([...always, ...words(text)]);
}

// ---------- what is in the frame ----------

/** The script with React and the ready-made parts. `whole` = with React's own explanations of mistakes. */
export async function kitScript(whole: boolean): Promise<string> {
  const font = readFileSync(ofFrontend.resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2")).toString("base64");
  await using bundle = await rolldown({
    input: kit("index.tsx"),
    logLevel: "silent",
    platform: "browser",
    transform: { define: { "process.env.NODE_ENV": JSON.stringify(whole ? "development" : "production") }, jsx: { runtime: "automatic", development: false } },
    plugins: [{ name: "font", resolveId: (id) => (id === "z7:font" ? "\0font" : null), load: (id) => (id === "\0font" ? `export default "data:font/woff2;base64,${font}"` : null) }],
  });
  const { output } = await bundle.generate({ format: "iife", minify: true, codeSplitting: false });
  return `window.diagramLook=(()=>{${own("diagram.js")};return diagramLook})();${output[0].code}`;
}
