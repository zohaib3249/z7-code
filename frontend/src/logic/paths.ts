import { createContext, type ReactNode } from "react";

/** Opens a file of the chat in the editor. Null = there is none to open in. */
export const OpenPath = createContext<{ open: (path: string, line: number | null) => void; /** The chat's folder. */ folder: string | null; /** Shows a picture of the chat's folder in the text. */ picture?: (path: string, name: string) => ReactNode } | null>(null);

/** "./shots/a b.png" or "/the/folder/shots/a.png" as the address of a picture: its path in the chat's folder. Null = it is somewhere else. */
export function picturePath(src: string, folder: string | null): string | null {
  let path = src;
  try {
    path = decodeURIComponent(src);
  } catch {
    // a "%" that is part of the name
  }
  if (folder !== null && path.startsWith(`${folder}/`)) path = path.slice(folder.length + 1);
  path = path.replace(/^(?:\.\/)+/, "");
  if (path === "" || /^(?:[a-z][a-z0-9+.-]*:|[/~\\])/i.test(path) || path.split("/").includes("..")) return null;
  return path;
}

/** "src/a.ts:12" or "src/a.ts#L12-20" in Claude's text: a file, maybe with a line. Plain words and code are not. `folder` = the chat's, whose name in front is left out. */
export function pathInText(text: string, folder: string | null = null): { path: string; line: number | null } | null {
  const m = /^(?:\.\/)?([^\s:#*?"'<>|()[\]{}$;,=]+?)(?::(\d+)(?::\d+)?(?:-\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(text);
  if (!m) return null;
  let path = m[1]!;
  if (folder !== null && path.startsWith(`${folder}/`)) path = path.slice(folder.length + 1);
  const line = Number(m[2] ?? m[3]) || null;
  const parts = path.split("/");
  if (path.startsWith("/") || path.startsWith("~") || parts.some((p) => p === "" || p === "." || p === "..")) return null;
  // "a.b" can be code as well as a file; with a folder or a line it is a file.
  const name = parts.at(-1)!;
  return (parts.length > 1 || line !== null) && /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(name) ? { path, line } : null;
}
