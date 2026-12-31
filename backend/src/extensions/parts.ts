import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import type { ExtensionParts, GrammarParts, IconParts, LanguageParts, SnippetParts, ThemeParts, ThemeRule } from "../../../shared/extensions.ts";
import { AppError } from "../lib/errors.ts";
import { parseLoose } from "../preview/launch.ts";

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const raws = (v: unknown): Raw[] => list(v).filter(isRaw);
const texts = (v: unknown): string[] => (typeof v === "string" ? [v] : list(v).filter((x): x is string => typeof x === "string"));
const onlyTexts = (v: unknown): Record<string, string> => (isRaw(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {});

const MAX_FILE = 8 * 1024 * 1024;
const PICTURES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const NAME_LISTS = ["fileExtensions", "fileNames", "folderNames", "folderNamesExpanded", "languageIds"];
const COLOUR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** What is of use to us in an unpacked extension. Everything is read as data; nothing of it is run. */
export function readParts(folder: string, id: string): ExtensionParts {
  const top = realpathSync(folder);
  /** A file of the extension, never one outside of it. Null = it is not there. */
  const bytes = (path: string): Buffer | null => {
    try {
      const real = realpathSync(resolve(top, path));
      if (!real.startsWith(top + sep) || statSync(real).size > MAX_FILE) return null;
      return readFileSync(real);
    } catch {
      return null;
    }
  };
  const json = (path: string): Raw | null => {
    const read = bytes(path);
    const value = read && parseLoose(read.toString("utf8"));
    return isRaw(value) ? value : null;
  };

  const about = json("package.json");
  if (!about) throw new AppError("bad_request", "This extension could not be read. Try another one.");
  const words = json("package.nls.json") ?? {};
  /** "%name%" stands for a text in another file. */
  const said = (v: unknown): string => str(v).replace(/^%(.+)%$/, (all, key: string) => {
    const word = words[key];
    return typeof word === "string" ? word : isRaw(word) ? str(word.message) : all;
  });
  const brings = isRaw(about.contributes) ? about.contributes : {};
  const title = said(about.displayName) || str(about.name) || id;

  const themes: (ThemeParts & { title: string })[] = [];
  for (const t of raws(brings.themes)) {
    const read = theme(json, str(t.path));
    if (read) themes.push({ id: `${id}#${themes.length}`, title: said(t.label) || title, dark: !/^(vs|hc-light)$/.test(str(t.uiTheme)), ...read });
  }

  const icons: (IconParts & { title: string })[] = [];
  for (const t of raws(brings.iconThemes)) {
    const path = str(t.path);
    const set = json(path);
    if (!set) continue;
    const pictures: Record<string, string> = {};
    for (const [name, one] of Object.entries(isRaw(set.iconDefinitions) ? set.iconDefinitions : {})) {
      const at = isRaw(one) ? str(one.iconPath) : "";
      const kind = extname(at).toLowerCase();
      const read = at === "" ? null : bytes(join(dirname(path), at));
      if (!read) continue;
      if (kind === ".svg") pictures[name] = read.toString("utf8");
      else if (PICTURES[kind]) pictures[name] = `data:${PICTURES[kind]};base64,${read.toString("base64")}`;
    }
    // Those that are letters of a font have no pictures.
    if (Object.keys(pictures).length > 0) icons.push({ id: `${id}#${icons.length}`, title: said(t.label) || title, names: { ...names(set), ...(isRaw(set.light) ? { light: names(set.light) } : {}) }, pictures });
  }

  const snippets: SnippetParts[] = [];
  for (const s of raws(brings.snippets)) {
    const read = json(str(s.path));
    const found = Object.entries(read ?? {}).flatMap(([name, one]) => {
      if (!isRaw(one)) return [];
      const [prefix, body] = [texts(one.prefix), texts(one.body).join("\n")];
      return prefix.length === 0 || body === "" ? [] : [{ prefix, body, about: texts(one.description).join(" ") || name }];
    });
    if (found.length > 0) snippets.push({ languages: texts(s.language).flatMap((l) => l.split(",")).map((l) => l.trim()).filter(Boolean), list: found });
  }

  const grammars: GrammarParts[] = raws(brings.grammars).flatMap((g) => {
    const read = bytes(str(g.path));
    const scope = str(g.scopeName);
    return read && scope ? [{ language: str(g.language) || null, scope, json: /json$/i.test(str(g.path)), text: read.toString("utf8"), into: texts(g.injectTo) }] : [];
  });
  const languages: (LanguageParts & { title: string })[] = raws(brings.languages).flatMap((l) => {
    const name = str(l.id);
    return name === "" ? [] : [{ id: name, title: said(texts(l.aliases)[0]) || name, endings: texts(l.extensions), fileNames: texts(l.filenames), settings: l.configuration ? json(str(l.configuration)) : null }];
  });
  // A language is of use only with its colours.
  const coloured = new Set(grammars.map((g) => g.language));
  const named = languages.filter((l) => coloured.has(l.id));

  const row = {
    id,
    title,
    about: said(about.description).slice(0, 400),
    version: str(about.version),
    sizeBytes: 0,
    themes: themes.map(({ id, title, dark }) => ({ id, title, dark })),
    icons: icons.map(({ id, title }) => ({ id, title })),
    snippets: snippets.reduce((n, s) => n + s.list.length, 0),
    languages: [...new Set(named.map((l) => l.title))],
    leftOut: str(about.main) !== "" || str(about.browser) !== "",
  };
  if (row.themes.length + row.icons.length + row.snippets + grammars.length === 0) {
    const letters = raws(brings.iconThemes).length > 0;
    throw new AppError("bad_request", letters ? "This icon set is made of letters, not pictures, so it can't be shown here. Try another one." : row.leftOut ? "This extension is a program for VS Code. Only colours, icons, snippets and languages can be added here." : "There are no colours, icons, snippets or languages in this extension. Try another one.");
  }
  const bare = <T extends { title: string }>({ title: _, ...rest }: T) => rest;
  return { row, themes: themes.map(bare), icons: icons.map(bare), snippets, languages: languages.map(bare), grammars };
}

/** Only what names a picture. */
function names(set: Raw): Raw {
  const out: Raw = {};
  for (const key of ["file", "folder", "folderExpanded"]) if (typeof set[key] === "string") out[key] = set[key];
  // Names are looked up in small letters.
  for (const key of NAME_LISTS) if (isRaw(set[key])) out[key] = Object.fromEntries(Object.entries(onlyTexts(set[key])).map(([k, v]) => [key === "languageIds" ? k : k.toLowerCase(), v]));
  return out;
}

/** With what it takes over from other files; what stands later counts more. */
function theme(json: (path: string) => Raw | null, path: string, deep = 0): Pick<ThemeParts, "colors" | "rules"> | null {
  const read = json(path);
  if (!read || deep > 5) return null;
  const under = typeof read.include === "string" ? theme(json, join(dirname(path), read.include), deep + 1) : null;
  const colors = Object.fromEntries(Object.entries(onlyTexts(read.colors)).filter(([, v]) => COLOUR.test(v)));
  const rules = raws(read.tokenColors).flatMap((r): ThemeRule[] => {
    const to = isRaw(r.settings) ? r.settings : {};
    const foreground = COLOUR.test(str(to.foreground)) ? str(to.foreground) : undefined;
    const fontStyle = typeof to.fontStyle === "string" ? to.fontStyle.replace(/[^a-z ]/g, "") : undefined;
    if (foreground === undefined && fontStyle === undefined) return [];
    return [{ scopes: texts(r.scope).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean), ...(foreground ? { foreground } : {}), ...(fontStyle !== undefined ? { fontStyle } : {}) }];
  });
  if (!under && Object.keys(colors).length + rules.length === 0) return null;
  return { colors: { ...under?.colors, ...colors }, rules: [...(under?.rules ?? []), ...rules] };
}
