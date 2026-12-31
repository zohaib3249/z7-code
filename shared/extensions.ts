/** Extensions of VS Code, only what is light in them: colours, icons, snippets and languages. Their programs are never run. */
export type ExtensionKind = "themes" | "icons" | "snippets" | "languages";

export interface ExtensionLook {
  /** "publisher.name#0": what `ExtensionUse` names. */
  id: string;
  title: string;
}
export interface ExtensionRow {
  /** "publisher.name" */
  id: string;
  title: string;
  about: string;
  version: string;
  /** What is kept of it on this computer. */
  sizeBytes: number;
  themes: (ExtensionLook & { dark: boolean })[];
  icons: ExtensionLook[];
  snippets: number;
  /** Names of the languages it brings colours for. */
  languages: string[];
  /** It has a program too, which is left out. */
  leftOut: boolean;
}
/** Which of them counts now. Null = the app's own. */
export interface ExtensionUse {
  /** In dark and in light. */
  dark: string | null;
  light: string | null;
  icons: string | null;
}
export interface ExtensionList {
  extensions: ExtensionRow[];
  use: ExtensionUse;
}
export interface ExtensionFound {
  id: string;
  title: string;
  about: string;
  version: string;
  downloads: number;
  /** The maker is known to Open VSX. */
  verified: boolean;
  here: boolean;
}

export interface ThemeRule {
  /** Empty = all text. */
  scopes: string[];
  foreground?: string;
  fontStyle?: string;
}
export interface ThemeParts {
  id: string;
  dark: boolean;
  colors: Record<string, string>;
  rules: ThemeRule[];
}
export interface IconParts {
  id: string;
  /** The lists of VS Code's icon sets: `file`, `fileExtensions`, `light` and so on. */
  names: Record<string, unknown>;
  /** By name: the text of an SVG, or a `data:` address. */
  pictures: Record<string, string>;
}
export interface SnippetParts {
  languages: string[];
  list: { prefix: string[]; body: string; about: string }[];
}
export interface LanguageParts {
  id: string;
  endings: string[];
  fileNames: string[];
  /** The file `language-configuration.json`, as it is. */
  settings: Record<string, unknown> | null;
}
export interface GrammarParts {
  /** Null = only used by others. */
  language: string | null;
  scope: string;
  json: boolean;
  text: string;
  /** Scopes it is put into. */
  into: string[];
}
/** All that is kept of one. */
export interface ExtensionParts {
  row: ExtensionRow;
  themes: ThemeParts[];
  icons: IconParts[];
  snippets: SnippetParts[];
  languages: LanguageParts[];
  grammars: GrammarParts[];
}

export interface ExtensionMethods {
  "extensions.list": { params: Record<string, never>; result: ExtensionList };
  /** On Open VSX. Only these words are sent. */
  "extensions.search": { params: { text: string; kind: ExtensionKind }; result: { found: ExtensionFound[] } };
  /** One by its exact name. */
  "extensions.look": { params: { id: string }; result: ExtensionFound };
  /** What it brings for the look counts at once. */
  "extensions.add": { params: { id: string }; result: ExtensionList };
  "extensions.remove": { params: { id: string }; result: ExtensionList };
  "extensions.use": { params: Partial<ExtensionUse>; result: ExtensionList };
}
