export interface CodeMapFolder {
  path: string;
  title: string;
  files: number;
  /** Classes, functions, components, routes … */
  symbols: number;
  /** Looked through for the last time that something was different. Null = not yet. */
  at: string | null;
  reading: { done: number; total: number } | null;
  there: boolean;
}

export interface CodeMapMethods {
  "codemap.list": { params: Record<string, never>; result: { on: boolean; folders: CodeMapFolder[] } };
  /** Everything in it is read anew. */
  "codemap.again": { params: { path: string }; result: Record<string, never> };
}
