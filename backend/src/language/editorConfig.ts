import { matchesGlob } from "node:path";

export type EditorSettings = Record<string, string>;

/** What `.editorconfig` files say about one file. The nearest file is first in `files`; `path` is from its folder. */
export function settingsFrom(files: readonly { text: string; path: string }[]): EditorSettings {
  const used: EditorSettings[] = [];
  for (const { text, path } of files) {
    const { top, own } = read(text, path);
    used.unshift(own);
    if (top) break;
  }
  return Object.assign({}, ...used) as EditorSettings;
}

function read(text: string, path: string): { top: boolean; own: EditorSettings } {
  let top = false;
  let applies: boolean | null = null;
  const own: EditorSettings = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[(.+)\]$/.exec(line)?.[1];
    if (section !== undefined) {
      applies = fits(section, path);
      continue;
    }
    const [, key, value] = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(line) ?? [];
    if (key === undefined || value === undefined) continue;
    if (applies === null) top ||= key.toLowerCase() === "root" && value.toLowerCase() === "true";
    else if (applies) own[key.toLowerCase()] = value.toLowerCase();
  }
  return { top, own };
}

function fits(section: string, path: string): boolean {
  const glob = section.includes("/") ? section.replace(/^\//, "") : `**/${section}`;
  // `{js}` alone is no choice for the shell, but it is one here.
  return matchesGlob(path, glob.replace(/\{([^{},]*)\}/g, "$1").replace(/\*\*(?=[^/])/g, "**/*"));
}

export function indentOf(s: EditorSettings): { spaces: boolean; size: number } | null {
  if (s.indent_style !== "tab" && s.indent_style !== "space" && s.indent_size === undefined) return null;
  const size = Number(s.indent_size === "tab" || s.indent_size === undefined ? s.tab_width : s.indent_size);
  return { spaces: s.indent_style !== "tab", size: Number.isInteger(size) && size > 0 && size <= 16 ? size : s.indent_style === "tab" ? 4 : 2 };
}
