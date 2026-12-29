import { hierarchy, pack } from "d3-hierarchy";

/** The picture of a repo: a circle for each folder, with its folders and files in it. Drawn on a square of this size. */
export const WORLD = 1000;

export interface Spot {
  /** Path from the top of the repo. "" = the repo itself. */
  path: string;
  name: string;
  x: number;
  y: number;
  r: number;
  /** 0 = the repo itself. */
  deep: number;
  /** Files in it; null = it is one. */
  files: number | null;
  /** Which of the big folders it belongs to, for its colour. */
  group: number;
  /** The folder it stands in. */
  above: string | null;
}
interface Node {
  path: string;
  name: string;
  size: number;
  inside: Node[];
}

function treeOf(files: readonly { path: string; parts: number }[]): Node {
  const root: Node = { path: "", name: "", size: 0, inside: [] };
  const folders = new Map([["", root]]);
  const folder = (path: string): Node => {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const made: Node = { path, name: path.slice(cut + 1), size: 0, inside: [] };
    folders.set(path, made);
    folder(cut < 0 ? "" : path.slice(0, cut)).inside.push(made);
    return made;
  };
  for (const { path, parts } of files) {
    const cut = path.lastIndexOf("/");
    folder(cut < 0 ? "" : path.slice(0, cut)).inside.push({ path, name: path.slice(cut + 1), size: 3 + parts, inside: [] });
  }
  /** A folder that only holds one other is one with it: "lib/src". */
  const short = (n: Node): Node => {
    let at = n;
    while (at.path !== "" && at.inside.length === 1 && at.inside[0]!.inside.length > 0) at = { ...at.inside[0]!, name: `${at.name}/${at.inside[0]!.name}` };
    return { ...at, inside: at.inside.map(short) };
  };
  return short(root);
}

export function layout(files: readonly { path: string; parts: number }[]): Spot[] {
  if (files.length === 0) return [];
  const root = hierarchy(treeOf(files), (n) => n.inside)
    .sum((n) => n.size)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.data.path.localeCompare(b.data.path));
  const placed = pack<Node>().size([WORLD, WORLD]).padding((n) => (n.depth === 0 ? 12 : n.depth === 1 ? 5 : 2))(root);
  const groups = new Map((placed.children ?? []).filter((c) => c.children).map((c, i) => [c.data.path, i]));
  return placed.descendants().map((n) => ({
    path: n.data.path,
    name: n.data.name,
    x: n.x,
    y: n.y,
    r: n.r,
    deep: n.depth,
    files: n.children ? n.leaves().length : null,
    group: groups.get(n.ancestors().at(-2)?.data.path ?? "") ?? -1,
    above: n.parent?.data.path ?? null,
  }));
}

/** What lies under a point: a file, else the innermost folder. `near` = so far beside a small file still counts. */
export function under(spots: readonly Spot[], x: number, y: number, near: number): Spot | null {
  let best: Spot | null = null;
  let gap = Number.POSITIVE_INFINITY;
  let folder: Spot | null = null;
  for (const s of spots) {
    const away = Math.hypot(s.x - x, s.y - y);
    if (s.files === null) {
      if (away - s.r <= Math.max(0, near - s.r) && away - s.r < gap) [best, gap] = [s, away - s.r];
    } else if (away <= s.r && (!folder || s.deep > folder.deep)) folder = s;
  }
  return best ?? folder;
}

/** The innermost folder that both stand in: lines between them bend to its middle, so those of one way run together. */
export function bend(of: ReadonlyMap<string, Spot>, a: Spot, b: Spot): Spot | null {
  const above = new Set<string>();
  for (let at = a.above; at !== null; at = of.get(at)?.above ?? null) above.add(at);
  for (let at = b.above; at !== null; at = of.get(at)?.above ?? null) if (above.has(at)) return of.get(at) ?? null;
  return null;
}
