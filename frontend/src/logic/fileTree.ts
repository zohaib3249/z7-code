// Changed files by folder, as an editor lists them: folders first, and one with nothing but a folder in it stands with it in one line.

export type TreeRow<F> = { kind: "folder"; path: string; name: string; depth: number; open: boolean; files: number } | { kind: "file"; file: F; name: string; depth: number };

interface Node<F> {
  folders: Map<string, Node<F>>;
  files: F[];
}
const byName = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
const nameIn = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** `root` = the folder all of them lie in, which is not named again. */
export function treeRows<F extends { path: string }>(files: readonly F[], folded: (folder: string) => boolean = () => false, root = ""): TreeRow<F>[] {
  const skip = root === "" ? 0 : root.length + 1;
  const top: Node<F> = { folders: new Map(), files: [] };
  for (const f of files) {
    let at = top;
    for (const part of f.path.slice(skip).split("/").slice(0, -1)) {
      const next: Node<F> = at.folders.get(part) ?? { folders: new Map(), files: [] };
      at.folders.set(part, next);
      at = next;
    }
    at.files.push(f);
  }
  const count = (n: Node<F>): number => n.files.length + [...n.folders.values()].reduce((sum, x) => sum + count(x), 0);
  const out: TreeRow<F>[] = [];
  const add = (node: Node<F>, folder: string, depth: number) => {
    for (const [first, child] of [...node.folders].sort(([a], [b]) => byName(a, b))) {
      let [name, at] = [first, child];
      while (at.files.length === 0 && at.folders.size === 1) {
        const [[more, inside]] = at.folders as unknown as [[string, Node<F>]];
        name += `/${more}`;
        at = inside;
      }
      const path = folder === "" ? name : `${folder}/${name}`;
      const open = !folded(path);
      out.push({ kind: "folder", path, name, depth, open, files: count(at) });
      if (open) add(at, path, depth + 1);
    }
    for (const file of node.files.toSorted((a, b) => byName(nameIn(a.path), nameIn(b.path)))) out.push({ kind: "file", file, name: nameIn(file.path), depth });
  };
  add(top, root, 0);
  return out;
}

/** The files as they stand in the tree, so what is shown beside it has the same order. */
export const inTreeOrder = <F extends { path: string }>(files: readonly F[]): F[] => treeRows(files).flatMap((r) => (r.kind === "file" ? [r.file] : []));
