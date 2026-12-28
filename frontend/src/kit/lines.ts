// Where the lines of an architecture drawing run: only through the free space between the rows of boxes and along the right
// edge, so none goes through a box. Every line has its own way there, and a free place for its number.

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Line {
  /** Of the link it belongs to. */
  n: number;
  points: [number, number][];
  mark: [number, number];
}
interface Way {
  n: number;
  from: Box;
  to: Box;
  /** The rows it leaves and enters by: the gap below row `out` and below row `into`. Null = straight to its neighbour. */
  gaps: { out: number; into: number } | null;
  down: boolean;
}

const mid = (b: Box) => b.x + b.w / 2;

/** `width` = of the whole place, `edge` = where the free strip on the right begins. */
export function linesOf(boxes: readonly Box[], links: readonly { from: string; to: string }[], width: number, edge: number): Line[] {
  const at = new Map(boxes.map((b) => [b.id, b]));
  const rows: { top: number; bottom: number; boxes: Box[] }[] = [];
  for (const b of [...boxes].sort((a, z) => a.y - z.y || a.x - z.x)) {
    const row = rows.at(-1);
    if (row && b.y < row.top + 8) {
      row.boxes.push(b);
      row.bottom = Math.max(row.bottom, b.y + b.h);
    } else rows.push({ top: b.y, bottom: b.y + b.h, boxes: [b] });
  }
  for (const r of rows) r.boxes.sort((a, z) => a.x - z.x);
  const rowOf = new Map(rows.flatMap((r, i) => r.boxes.map((b) => [b.id, i] as const)));

  const ways: Way[] = links.flatMap((l, n): Way[] => {
    const [from, to] = [at.get(l.from), at.get(l.to)];
    if (!from || !to || from === to) return [];
    const [a, b] = [rowOf.get(from.id)!, rowOf.get(to.id)!];
    if (a === b) {
      const row = rows[a]!.boxes;
      return [{ n, from, to, down: true, gaps: Math.abs(row.indexOf(from) - row.indexOf(to)) === 1 ? null : { out: a, into: a } }];
    }
    return [{ n, from, to, down: b > a, gaps: b > a ? { out: a, into: b - 1 } : { out: a - 1, into: b } }];
  });

  // The places at a side of a box, in the order of where the lines go, so they don't cross at the box.
  const sides = new Map<string, { way: Way; end: "from" | "to"; other: number }[]>();
  const side = (way: Way, end: "from" | "to") => {
    const box = way[end];
    const same = way.gaps !== null && rowOf.get(way.from.id) === rowOf.get(way.to.id);
    const below = same || (end === "from" ? way.down : !way.down);
    const key = `${box.id}\n${below}`;
    // One that goes round by the edge leaves on that side.
    const other = way.gaps && way.gaps.out !== way.gaps.into ? edge : mid(way[end === "from" ? "to" : "from"]);
    sides.set(key, [...(sides.get(key) ?? []), { way, end, other }]);
  };
  for (const w of ways) if (w.gaps) (side(w, "from"), side(w, "to"));
  const ports = new Map<string, number>();
  for (const all of sides.values()) {
    all.sort((a, z) => a.other - z.other || a.way.n - z.way.n);
    all.forEach(({ way, end }, i) => ports.set(`${way.n}${end}`, way[end].x + (way[end].w * (i + 1)) / (all.length + 1)));
  }

  // In each gap every line gets a height of its own, unless they are far from each other.
  const lanes = new Map<number, { left: number; right: number; n: number; lane: number }[]>();
  const take = (gap: number, n: number, a: number, b: number) => {
    const all = lanes.get(gap) ?? [];
    lanes.set(gap, all);
    const [left, right] = [Math.min(a, b) - 14, Math.max(a, b) + 14];
    let lane = 0;
    while (all.some((o) => o.lane === lane && o.left < right && left < o.right)) lane += 1;
    all.push({ left, right, n, lane });
  };
  const round = ways.filter((w) => w.gaps && w.gaps.out !== w.gaps.into);
  for (const w of ways) {
    if (!w.gaps) continue;
    let [a, b] = [ports.get(`${w.n}from`)!, ports.get(`${w.n}to`)!];
    if (w.gaps.out === w.gaps.into) {
      if (Math.abs(a - b) < 10 && a > w.to.x + 6 && a < w.to.x + w.to.w - 6) ports.set(`${w.n}to`, (b = a));
      take(w.gaps.out, w.n, a, b);
    } else {
      take(w.gaps.out, w.n, a, width);
      take(w.gaps.into, w.n, b, width);
    }
  }
  const heightOf = (gap: number, n: number) => {
    const all = lanes.get(gap)!;
    const count = Math.max(...all.map((o) => o.lane)) + 1;
    const top = rows[gap]!.bottom;
    const free = (rows[gap + 1]?.top ?? top + 40) - top;
    return top + (free * (all.find((o) => o.n === n)!.lane + 1)) / (count + 1);
  };

  const marks: [number, number][] = [];
  const between = new Map<string, number>();
  return ways.map((w) => {
    let points: [number, number][];
    if (w.gaps === null) {
      const right = w.to.x > w.from.x;
      // Several between the same two stand below each other.
      const pair = [w.from.id, w.to.id].sort().join("\n");
      const k = between.get(pair) ?? 0;
      between.set(pair, k + 1);
      const y = Math.min(w.from.y + 24 + k * 22, w.from.y + w.from.h - 8);
      points = [[right ? w.from.x + w.from.w : w.from.x, y], [right ? w.to.x : w.to.x + w.to.w, y]];
    } else {
      const [a, b] = [ports.get(`${w.n}from`)!, ports.get(`${w.n}to`)!];
      const same = rowOf.get(w.from.id) === rowOf.get(w.to.id);
      const start: [number, number] = [a, same || w.down ? w.from.y + w.from.h : w.from.y];
      const end: [number, number] = [b, !same && w.down ? w.to.y : w.to.y + w.to.h];
      const y1 = heightOf(w.gaps.out, w.n);
      if (w.gaps.out === w.gaps.into) points = a === b ? [start, end] : [start, [a, y1], [b, y1], end];
      else {
        // Its number has to fit in as well.
        const x = edge + ((width - 6 - edge) * (round.indexOf(w) + 1)) / (round.length + 1);
        const y2 = heightOf(w.gaps.into, w.n);
        points = [start, [a, y1], [x, y1], [x, y2], [b, y2], end];
      }
    }
    const mark = place(points, marks);
    marks.push(mark);
    return { n: w.n, points, mark };
  });
}

/** On the longest piece first, in its middle, away from the numbers that are there. */
function place(points: readonly [number, number][], taken: readonly [number, number][]): [number, number] {
  const pieces = points.slice(1).map((p, i) => [points[i]!, p] as const).sort(([a, b], [c, d]) => Math.hypot(d[0] - c[0], d[1] - c[1]) - Math.hypot(b[0] - a[0], b[1] - a[1]));
  const near = ([x, y]: [number, number]) => Math.min(Infinity, ...taken.map(([a, b]) => Math.hypot(a - x, b - y)));
  let best: [number, number] = points[0]!;
  let most = -1;
  for (const [a, b] of pieces) {
    for (const part of [0.5, 0.35, 0.65, 0.22, 0.78]) {
      const p: [number, number] = [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
      const far = near(p);
      if (far >= 21) return p;
      if (far > most) [best, most] = [p, far];
    }
  }
  return best;
}

/** With round corners, as the "d" of a path. */
export function pathOf(points: readonly [number, number][], r = 8): string {
  let d = `M${points[0]!.join(" ")}`;
  for (let i = 1; i < points.length; i++) {
    const [p, next] = [points[i]!, points[i + 1]];
    if (!next) return `${d}L${p.join(" ")}`;
    const before = points[i - 1]!;
    const step = (to: readonly [number, number]): string => {
      const long = Math.hypot(to[0] - p[0], to[1] - p[1]);
      const k = long === 0 ? 0 : Math.min(r, long / 2) / long;
      return `${p[0] + (to[0] - p[0]) * k} ${p[1] + (to[1] - p[1]) * k}`;
    };
    d += `L${step(before)}Q${p.join(" ")} ${step(next)}`;
  }
  return d;
}
