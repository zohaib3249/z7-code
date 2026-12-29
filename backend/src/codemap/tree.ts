import { filesOfAll } from "../workspace/files.ts";

// All files of a folder, also those that are no code: settings, documents, scripts, pictures. One line for each folder with the
// names behind it, and only as deep as it stays short.

const MOST_LETTERS = 7_000;
const MOST_NAMES = 40;

interface Dir {
  files: string[];
  /** With those further inside. */
  count: number;
  inside: string[];
}
export async function treeText(root: string, within: string): Promise<string> {
  const at = within.replace(/^\.?\/+|\/+$/g, "");
  const all = (await filesOfAll(root)).filter((f) => at === "" || f === at || f.startsWith(`${at}/`));
  if (all.length === 0) return `There is no folder or file ${JSON.stringify(within)} here. Give one from the top of the repo, or leave \`path\` out for all of it.`;
  if (all.length === 1 && all[0] === at) return `${at} is a file. For what stands in it: do "overview" with this \`path\`.`;
  const dirs = new Map<string, Dir>();
  const dir = (path: string): Dir => {
    let d = dirs.get(path);
    if (!d) {
      dirs.set(path, (d = { files: [], count: 0, inside: [] }));
      if (path !== at) dir(above(path)).inside.push(path);
    }
    return d;
  };
  const above = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  for (const f of all) {
    dir(above(f)).files.push(f.slice(f.lastIndexOf("/") + 1));
    for (let p = above(f); ; p = above(p)) {
      dir(p).count++;
      if (p === at) break;
    }
  }
  const text = (deepest: number, names: number): string => {
    const lines: string[] = [];
    const walk = (path: string, before: string, deep: number) => {
      const d = dirs.get(path)!;
      const own = d.files.sort((a, b) => a.localeCompare(b));
      const cut = deep >= deepest && d.inside.length > 0;
      const label = path === at ? `${at === "" ? "." : at}/` : `${path.slice(before.length)}/`;
      // A folder that only holds one other is written in one line with it.
      if (own.length === 0 && d.inside.length === 1 && path !== at && !cut) return walk(d.inside[0]!, before, deep);
      lines.push(`${" ".repeat(deep)}${label}${cut || own.length > names ? ` ${d.count} files` : ""}${own.length > 0 && names > 0 ? `: ${own.slice(0, names).join(" ")}${own.length > names ? ` +${own.length - names}` : ""}` : ""}`);
      if (!cut) for (const o of d.inside.sort((a, b) => a.localeCompare(b))) walk(o, `${path}${path === "" ? "" : "/"}`, deep + 1);
    };
    walk(at, "", 0);
    return lines.join("\n");
  };
  let out = "";
  for (const [deep, names] of [[99, MOST_NAMES], [99, 15], [5, 12], [4, 10], [3, 10], [3, 5], [2, 8], [2, 3], [1, 12], [1, 0]] as const) if ((out = text(deep, names)).length <= MOST_LETTERS) break;
  return `${all.length} files${/ \+\d+$| \d+ files/m.test(out) ? ", not all are shown: give a folder as `path` to see the rest of it" : ""}\n${out.slice(0, MOST_LETTERS * 2)}`;
}
