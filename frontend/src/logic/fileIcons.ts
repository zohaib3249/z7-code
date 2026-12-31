/** Which picture stands before the name of a file or folder: a list as VS Code's icon sets have it. */
export interface IconNames {
  file?: string;
  folder?: string;
  folderExpanded?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  folderNames?: Record<string, string>;
  folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}
export interface IconSet extends IconNames {
  /** Others on a light page. */
  light?: IconNames;
  /** The picture as an address; null = this set has none with this name. */
  picture: (name: string) => string | null;
}
export interface IconOf {
  path: string;
  folder?: boolean;
  open?: boolean;
}

/** Sets name some files by their language only. */
const LANGUAGES: Record<string, string> = { ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact", py: "python", pyi: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift", cs: "csharp", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", php: "php", sh: "shellscript", bash: "shellscript", zsh: "shellscript", sql: "sql", yaml: "yaml", yml: "yaml", json: "json", jsonc: "jsonc", md: "markdown", html: "html", htm: "html", css: "css", scss: "scss", less: "less", vue: "vue", svelte: "svelte", xml: "xml", dockerfile: "dockerfile", lua: "lua", r: "r", dart: "dart", ps1: "powershell" };

const own = (list: Record<string, string> | undefined, key: string): string | undefined => (list && Object.hasOwn(list, key) ? list[key] : undefined);

/** The name of the picture, or null when the set has none for it. The longest ending counts: `test.ts` before `ts`. */
export function iconName(set: IconNames, { path, folder = false, open = false }: IconOf): string | null {
  const parts = path.toLowerCase().split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  const names = [...(parts.length > 1 ? [`${parts.at(-2)}/${name}`] : []), name];
  if (folder) {
    for (const n of names) {
      const found = (open ? own(set.folderNamesExpanded, n) : undefined) ?? own(set.folderNames, n);
      if (found) return found;
    }
    return (open ? set.folderExpanded : undefined) ?? set.folder ?? null;
  }
  for (const n of names) {
    const found = own(set.fileNames, n);
    if (found) return found;
  }
  const ends: string[] = [];
  for (let at = name.indexOf("."); at >= 0; at = name.indexOf(".", at + 1)) ends.push(name.slice(at + 1));
  for (const end of ends) {
    const found = own(set.fileExtensions, end);
    if (found) return found;
  }
  return own(set.languageIds, LANGUAGES[ends.at(-1) ?? name] ?? "") ?? set.file ?? null;
}

/** The address of the picture for this file. */
export function pictureOf(set: IconSet, of: IconOf, dark: boolean): string | null {
  const usual = iconName(set, of);
  // What is said for a light page only counts where it says more than "some file".
  const light = dark || !set.light ? null : iconName({ ...set.light, ...{ file: undefined, folder: undefined, folderExpanded: undefined } } as IconNames, of);
  const name = light ?? usual;
  return name === null ? null : set.picture(name);
}
