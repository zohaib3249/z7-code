export interface CodeMapFolder {
  path: string;
  title: string;
  files: number;
  /** Classes, functions, components, routes … */
  symbols: number;
  /** When something was different for the last time. Null = not read yet. */
  at: string | null;
  reading: { done: number; total: number } | null;
  there: boolean;
}

/** Something in the code that has a name. It is found again by its file, name and line. */
export interface CodePart {
  file: string;
  line: number;
  end: number;
  /** With its class: "Orders.save". */
  name: string;
  kind: string;
  sign: string;
  doc: string;
}
export interface CodeUser {
  file: string;
  lines: number[];
  /** What it is used in. Null = at the top of the file. */
  by: CodePart | null;
  how: "calls" | "shows" | "extends" | "names";
  /** False = it has this name, and what it is called on is not known. */
  sure: boolean;
}
export interface CodeNews {
  path: string;
  kind: "new" | "changed" | "moved" | "gone";
  was: string | null;
  at: string;
  added: string[];
  changed: string[];
  gone: string[];
}
export interface CodeMapView {
  title: string;
  path: string;
  at: string | null;
  symbols: number;
  languages: { name: string; files: number }[];
  madeWith: string[];
  starts: string[];
  files: { path: string; lines: number; parts: number }[];
  /** Which file uses which, by their place in `files`: the first one imports the second. */
  links: [number, number][];
  routes: { name: string; answer: string; file: string; line: number | null }[];
  mostUsed: (CodePart & { files: number })[];
  news: CodeNews[];
}
export interface CodeFileView {
  doc: string;
  /** `deep` = inside of the one before it. */
  parts: (CodePart & { deep: number })[];
  uses: string[];
  usedBy: string[];
}

export interface CodeMapMethods {
  "codemap.list": { params: Record<string, never>; result: { on: boolean; folders: CodeMapFolder[] } };
  /** Everything in it is read anew. */
  "codemap.again": { params: { path: string }; result: Record<string, never> };
  /** One repo as a picture, as its files are now. */
  "codemap.get": { params: { path: string }; result: CodeMapView };
  "codemap.file": { params: { path: string; file: string }; result: CodeFileView };
  "codemap.part": { params: { path: string; file: string; name: string; line: number }; result: { part: CodePart; code: string; users: CodeUser[]; uses: CodePart[] } };
  "codemap.find": { params: { path: string; words: string }; result: { parts: CodePart[] } };
}
