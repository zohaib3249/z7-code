import type { Bundle, Tie } from "./repoMap.ts";

/**
 * Where everything stands: repos that mostly send on the left, repos that mostly read on the right, and what they
 * share between them. Every repo has one box. The same repos always give the same picture.
 */
export interface Spot {
  id: string;
  is: "repo" | "bundle";
  side: "left" | "middle" | "right";
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Wire extends Tie {
  /** From the repo to the thing. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export interface Picture {
  spots: Spot[];
  wires: Wire[];
  /** Repos that share nothing. */
  alone: string[];
  width: number;
  height: number;
}

export const REPO = { w: 218, h: 58, gap: 8 };
export const THING = { w: 238, h: 24, gap: 3 };
const GAP = { min: 90, max: 300 };
/** Room between groups of repos that have nothing to do with each other. */
const APART = 13;

/** `shape` = width by height of the place it is shown in; the room for the lines follows it. */
export function layout(repos: readonly string[], bundles: readonly Bundle[], ties: readonly Tie[], shape = 1): Picture {
  const names = [...repos].sort((a, b) => a.localeCompare(b));
  const alone = names.filter((n) => !ties.some((t) => t.repo === n));
  const right = new Set(names.filter((n) => balance(n, bundles) < 0));
  const parts = partsOf(ties).map((mine) => placed(mine, right));
  const height = parts.reduce((sum, p) => sum + p.height + APART, -APART);
  const gap = Math.round(Math.min(GAP.max, Math.max(GAP.min, (Math.max(height, 1) * shape - 2 * REPO.w - THING.w) / 2)));
  const xs = { left: 0, middle: REPO.w + gap, right: REPO.w + THING.w + 2 * gap };
  const spots: Spot[] = [];
  let top = 0;
  for (const p of parts) {
    for (const side of ["left", "middle", "right"] as const)
      p[side].forEach((id, i) => {
        const size = side === "middle" ? THING : REPO;
        spots.push({ id, is: side === "middle" ? "bundle" : "repo", side, x: xs[side], y: Math.round(top + p.tops[side][i]!), w: size.w, h: size.h });
      });
    top += p.height + APART;
  }
  return { spots, wires: wired(spots, ties), alone, width: xs.right + REPO.w, height: Math.max(0, height) };
}

/** Over 0: more repos read from it than it reads from. */
function balance(repo: string, bundles: readonly Bundle[]): number {
  let n = 0;
  for (const b of bundles)
    for (const t of b.things) {
      if (t.writers.includes(repo)) n += t.readers.filter((r) => r !== repo).length + 0.01;
      if (t.readers.includes(repo)) n -= t.writers.filter((w) => w !== repo).length + 0.01;
    }
  return n;
}

/** Ties that hang together, the largest group first. */
function partsOf(ties: readonly Tie[]): Tie[][] {
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let at = id;
    while ((root.get(at) ?? at) !== at) at = root.get(at)!;
    return at;
  };
  for (const t of ties) {
    const [a, b] = [find(`repo:${t.repo}`), find(t.bundle)];
    root.set(a, a);
    root.set(b, a);
  }
  const out = new Map<string, Tie[]>();
  for (const t of ties) {
    const key = find(t.bundle);
    out.set(key, [...(out.get(key) ?? []), t]);
  }
  return [...out.values()].sort((a, b) => b.length - a.length || a[0]!.id.localeCompare(b[0]!.id));
}

type Columns = Record<Spot["side"], string[]>;

function placed(ties: readonly Tie[], right: ReadonlySet<string>): Columns & { tops: Record<Spot["side"], number[]>; height: number } {
  const best = ordered(ties, right);
  const tall = (n: number, s: typeof REPO) => n * (s.h + s.gap) - s.gap;
  const height = Math.max(tall(best.left.length, REPO), tall(best.right.length, REPO), tall(best.middle.length, THING));
  // The middle is the fullest, so it is spread evenly; the repos stand beside what they use.
  const step = best.middle.length < 2 ? 0 : Math.min(THING.h + 10, (height - THING.h) / (best.middle.length - 1));
  const from = (height - THING.h - step * (best.middle.length - 1)) / 2;
  const middle = best.middle.map((_, i) => from + i * step);
  const centre = new Map(best.middle.map((id, i) => [id, middle[i]! + THING.h / 2]));
  const beside = (repos: string[]) =>
    settle(
      repos.map((r) => mean(ties.filter((t) => t.repo === r).map((t) => centre.get(t.bundle)!)) - REPO.h / 2),
      REPO.h + REPO.gap,
      height - REPO.h,
    );
  return { ...best, tops: { left: beside(best.left), middle, right: beside(best.right) }, height };
}

/** The order in each column with few lines crossing: each one stands at the middle of what it is tied to, then neighbours swap while that helps. */
function ordered(ties: readonly Tie[], right: ReadonlySet<string>): Columns {
  const repos = [...new Set(ties.map((t) => t.repo))].sort((a, b) => a.localeCompare(b));
  const things = [...new Set(ties.map((t) => t.bundle))].sort((a, b) => a.localeCompare(b));
  const near = new Map<string, string[]>();
  for (const t of ties) {
    near.set(t.repo, [...(near.get(t.repo) ?? []), t.bundle]);
    near.set(t.bundle, [...(near.get(t.bundle) ?? []), t.repo]);
  }
  const start = (list: string[]) => [...list].sort((a, b) => near.get(b)!.length - near.get(a)!.length);
  let best: Columns | null = null;
  let fewest = Infinity;
  for (const first of [things, start(things), [...things].reverse()]) {
    const now: Columns = { left: repos.filter((r) => !right.has(r)), middle: first, right: repos.filter((r) => right.has(r)) };
    for (let round = 0; round < 16; round++) {
      const at = places(now.middle);
      now.left = byMean(now.left, near, at);
      now.right = byMean(now.right, near, at);
      now.middle = byMean(now.middle, near, new Map([...places(now.left), ...places(now.right)]));
      const n = crossings(now, near);
      if (n < fewest) [fewest, best] = [n, { ...now }];
    }
  }
  const out = best ?? { left: [], middle: [], right: [] };
  for (let round = 0; round < 12; round++) {
    let better = false;
    for (const side of ["middle", "left", "right"] as const) {
      const others = side === "middle" ? [places(out.left), places(out.right)] : [places(out.middle)];
      const list = out[side];
      for (let i = 0; i + 1 < list.length; i++) {
        const [a, b] = [list[i]!, list[i + 1]!];
        const cost = (upper: string, lower: string) => others.reduce((sum, at) => sum + crossed(near.get(upper)!, near.get(lower)!, at), 0);
        if (cost(b, a) >= cost(a, b)) continue;
        [list[i], list[i + 1]] = [b, a];
        better = true;
      }
    }
    if (!better) break;
  }
  return out;
}
/** 0 to 1, so a short column pulls as much as a long one. */
const places = (list: readonly string[]) => new Map(list.map((id, i) => [id, (i + 0.5) / list.length]));
const byMean = (list: readonly string[], near: ReadonlyMap<string, string[]>, at: ReadonlyMap<string, number>) => {
  const pull = new Map(list.map((id) => [id, mean(near.get(id)!.map((n) => at.get(n)!))]));
  return [...list].sort((a, b) => pull.get(a)! - pull.get(b)! || a.localeCompare(b));
};
function crossed(upper: readonly string[], lower: readonly string[], at: ReadonlyMap<string, number>): number {
  let n = 0;
  for (const u of upper) for (const l of lower) if ((at.get(u) ?? -1) > (at.get(l) ?? Infinity)) n += 1;
  return n;
}
function crossings(c: Columns, near: ReadonlyMap<string, string[]>): number {
  const at = places(c.middle);
  let n = 0;
  for (const side of [c.left, c.right]) for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) n += crossed(near.get(side[i]!)!, near.get(side[j]!)!, at);
  return n;
}
const mean = (list: readonly number[]) => (list.length === 0 ? 0 : list.reduce((a, b) => a + b, 0) / list.length);

/** As near to where they want to be as goes, in this order, at least `step` apart and between 0 and `end`. */
export function settle(want: readonly number[], step: number, end: number): number[] {
  const blocks: { at: number; n: number }[] = [];
  want.forEach((w, i) => {
    let block = { at: w - i * step, n: 1 };
    for (let last = blocks.at(-1); last && last.at > block.at; last = blocks.at(-1)) {
      blocks.pop();
      block = { at: (last.at * last.n + block.at * block.n) / (last.n + block.n), n: last.n + block.n };
    }
    blocks.push(block);
  });
  const most = end - (want.length - 1) * step;
  return blocks.flatMap((b) => Array<number>(b.n).fill(Math.max(0, Math.min(most, b.at)))).map((at, i) => at + i * step);
}

/** Lines end one below the other at a repo, and at one point of a thing. */
function wired(spots: readonly Spot[], ties: readonly Tie[]): Wire[] {
  const at = new Map(spots.map((s) => [s.id, s]));
  return spots
    .filter((s) => s.is === "repo")
    .flatMap((s) => {
      const mine = ties.filter((t) => t.repo === s.id).sort((a, b) => at.get(a.bundle)!.y - at.get(b.bundle)!.y);
      const step = Math.min(7, (s.h - 14) / Math.max(1, mine.length - 1));
      return mine.map((t, i): Wire => {
        const b = at.get(t.bundle)!;
        const left = s.side === "left";
        return { ...t, x1: left ? s.x + s.w : s.x, y1: s.y + s.h / 2 + (i - (mine.length - 1) / 2) * step, x2: left ? b.x : b.x + b.w, y2: b.y + b.h / 2 };
      });
    });
}
