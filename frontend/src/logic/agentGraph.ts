import type { AskLine, HelperLine, MethodResult, PartLine } from "../../../shared/protocol.ts";
import { isWorking } from "./helpers.ts";

/** Who started whom, for one message: the message, the chat's own agent, those it started, those they started. */
export type AgentNode = { id: string; /** In ms. `end` = Infinity while it works. */ start: number; end: number; works: boolean; kids: AgentNode[] } & (
  | { is: "you"; ask: AskLine }
  | { is: "main"; ask: AskLine; /** Others it gave work to for this message. */ repos: string[] }
  | { is: "agent"; helper: HelperLine; /** The chat it belongs to, if that is one in a connected repo. */ threadId: string | null; /** Its work for a message before, only to show where it goes on. */ earlier?: true }
  | { is: "repo"; part: PartLine }
);

const ms = (at: string) => Date.parse(at);
const works = (state: HelperLine["state"]) => isWorking({ state });

export function treesOf({ asks, helpers, parts }: MethodResult<"helpers.list">): AgentNode[] {
  return asks.map((ask, n): AgentNode => {
    const repos = parts.flatMap((part) =>
      // One the user added by hand was given nothing yet: it stands with the newest message.
      (part.given.length > 0 ? part.given : n === asks.length - 1 ? [{ askId: ask.id, at: ask.startedAt }] : []).flatMap((g, i): AgentNode[] => {
        if (g.askId !== ask.id) return [];
        const [from, to] = [i === 0 ? -Infinity : ms(g.at), ms(part.given[i + 1]?.at ?? "") || Infinity];
        const mine = part.helpers.filter((h) => ms(h.startedAt) >= from && ms(h.startedAt) < to);
        const busy = to === Infinity && (part.runState === "running" || part.runState === "waiting" || part.runState === "queued");
        return [{ is: "repo", id: `${ask.id} ${part.threadId} ${i}`, part, start: ms(g.at), end: Infinity, works: busy, kids: under(mine, part.threadId, part.helpers) }];
      }),
    );
    const own = under(helpers.filter((h) => h.askId === ask.id), null, helpers);
    const time = { start: ms(ask.startedAt), end: ask.endedAt === null ? Infinity : ms(ask.endedAt), works: works(ask.state) };
    const main: AgentNode = { is: "main", id: `${ask.id} main`, ask, repos: [...new Set(repos.flatMap((r) => (r.is === "repo" ? [r.part.repo] : [])))], ...time, kids: [...own, ...repos].sort((a, b) => a.start - b.start) };
    return { is: "you", id: ask.id, ask, ...time, kids: [main] };
  });
}

/** `list` = also those of other messages: one that was woken hangs on what it did before, and that is shown again when it was for another message. */
function under(all: readonly HelperLine[], threadId: string | null, list: readonly HelperLine[]): AgentNode[] {
  const here = new Set(all.map((h) => h.id));
  const above = (h: HelperLine) => (h.before !== null && here.has(h.before) ? h.before : h.parentId !== null && here.has(h.parentId) ? h.parentId : null);
  const of = (parent: string | null): AgentNode[] =>
    all
      .filter((h) => above(h) === parent)
      .map((h): AgentNode => {
        const node: AgentNode = { is: "agent", id: h.id, helper: h, threadId, start: ms(h.startedAt), end: h.endedAt !== null ? ms(h.endedAt) : isWorking(h) ? Infinity : ms(h.startedAt), works: isWorking(h), kids: of(h.id) };
        const before = h.before === null || here.has(h.before) ? undefined : list.find((o) => o.id === h.before);
        // It stands where the work now begins, or the row would say a time from another message.
        return before === undefined ? node : { ...node, id: `${h.id} before`, helper: before, works: false, earlier: true, kids: [node] };
      })
      .sort((a, b) => a.start - b.start);
  return of(null);
}

export const count = (n: AgentNode): number => n.kids.reduce((sum, k) => sum + count(k), n.is === "agent" && !n.earlier ? 1 : 0);
export const anyWorks = (n: AgentNode): boolean => n.works || n.kids.some(anyWorks);

/** Claude writes one start after the other, so those of one go are some seconds apart. */
const ONE_GO = 60_000;
/** Those that were started together, in the order they were. Only what came before decides, so nothing changes its place later. */
export function together(kids: readonly AgentNode[]): AgentNode[][] {
  const rows = (all: readonly AgentNode[]) => {
    const out: AgentNode[][] = [];
    for (const k of all) {
      const last = out.at(-1);
      if (last && k.start - last.at(-1)!.start <= ONE_GO && last.some((o) => o.end > k.start)) last.push(k);
      else out.push([k]);
    }
    return out;
  };
  // Nobody waits for another repo, so work there says nothing about which agents came together.
  return [...rows(kids.filter((k) => k.is !== "repo")), ...rows(kids.filter((k) => k.is === "repo"))].sort((a, b) => a[0]!.start - b[0]!.start);
}

export interface NodeSpot {
  node: AgentNode;
  x: number;
  y: number;
  w: number;
  h: number;
}
/** From below one, along the row, to the top of the other. */
export interface NodeWire {
  id: string;
  works: boolean;
  x1: number;
  y1: number;
  /** Where it turns. */
  turn: number;
  x2: number;
  y2: number;
}
export interface TreePicture {
  spots: NodeSpot[];
  wires: NodeWire[];
  /** Above a row. `then` = there is a row before it, `at` = when it was started, if that is another minute than what stands before it. */
  times: { id: string; then: boolean; at: number | null; x: number; y: number }[];
  width: number;
  height: number;
}

const TALL = { you: 70, main: 88, only: 72, short: 54, agent: 104, repo: 86 } as const;
/** About how wide a letter is, for whether a message needs its second line. */
const LETTER = 5.7;
const GAP = 10;
/** It stands alone in its row, and the name of any program fits in beside its state. */
const MAIN = 190;
/** The line goes down inside the left edge of the one that started others; those stand further in. */
const LINE = 18;
const IN = 36;
/** Above a row: with its time, and where a full row goes on in the next. */
const ABOVE = { time: 40, more: 26, straight: 24 };
const TURN = 13;

/** All are as wide, and so many fit beside each other. */
export function nodeWidth(room: number): number {
  const inner = room - IN;
  const least = room > 700 ? 184 : 150;
  const columns = Math.max(1, Math.floor((inner + GAP) / (least + GAP)));
  return Math.max(150, Math.min(220, Math.floor((inner - (columns - 1) * GAP) / columns)));
}

/** Top to bottom, never wider than `room` unless it is too deep for that. Everything hangs on the left, so a new one doesn't move those before it. */
export function layoutTree(root: AgentNode, room: number): TreePicture {
  const w = nodeWidth(room);
  const out: TreePicture = { spots: [], wires: [], times: [], width: 0, height: 0 };
  /** Gives back how much room it took. */
  const put = (node: AgentNode, x: number, y: number, room: number): { w: number; h: number } => {
    const wide = node.is === "you" ? Math.max(w, Math.min(room, 2 * w + GAP)) : node.is === "main" ? Math.max(w, Math.min(room, MAIN)) : w;
    const own: NodeSpot = { node, x, y, w: wide, h: node.is === "you" && node.ask.text.length * LETTER < wide - 22 && !node.ask.text.includes("\n") ? TALL.short : node.is === "main" && node.repos.length === 0 ? TALL.only : TALL[node.is] };
    out.spots.push(own);
    let [right, at] = [wide, own.h];
    const wire = (to: AgentNode, x2: number, y2: number) => out.wires.push({ id: to.id, works: to.works, x1: x + LINE, y1: y + own.h, turn: y2 - TURN, x2, y2 });
    if (node.is === "you") {
      for (const k of node.kids) {
        at += ABOVE.straight;
        wire(k, x + LINE, y + at);
        const took = put(k, x, y + at, room);
        [right, at] = [Math.max(right, took.w), at + took.h];
      }
      return { w: right, h: at };
    }
    const inner = room - IN;
    let before: number | null = null;
    for (const row of together(node.kids)) {
      const { id, start } = row[0]!;
      const later = Math.floor(start / 60_000) === Math.floor((before ?? node.start) / 60_000) ? null : start;
      const named = before !== null || later !== null;
      const above = named ? ABOVE.time : ABOVE.more;
      if (named) out.times.push({ id, then: before !== null, at: later, x: x + LINE + 8, y: y + at + above - TURN - 18 });
      before = start;
      at += above;
      const allFit = row.reduce((sum, k) => sum + widest(k, w) + GAP, -GAP) <= inner;
      const each = share(row, inner, w);
      let [left, tall] = [0, 0];
      for (const k of row) {
        const need = allFit ? widest(k, w) : k.kids.length > 0 ? each : w;
        if (left > 0 && left + need > inner) [at, left, tall] = [at + tall + ABOVE.more, 0, 0];
        wire(k, x + IN + left + w / 2, y + at);
        const took = put(k, x + IN + left, y + at, need);
        left += took.w + GAP;
        tall = Math.max(tall, took.h);
        right = Math.max(right, IN + left - GAP);
      }
      at += tall;
    }
    return { w: right, h: at };
  };
  const all = put(root, 0, 0, room);
  return { ...out, width: all.w, height: all.h };
}

/** With every row in one line. */
const widest = (n: AgentNode, w: number): number => Math.max(w, ...together(n.kids).map((row) => IN + row.reduce((sum, k) => sum + widest(k, w) + GAP, -GAP)));

/** When not all fit: those that started others get what the rest leave free, side by side as long as one column fits under each. */
function share(row: readonly AgentNode[], inner: number, w: number): number {
  const many = row.filter((k) => k.kids.length > 0).length;
  const least = w + IN;
  const free = inner - (row.length - many) * (w + GAP);
  const room = free >= least ? free : inner;
  const beside = Math.max(1, Math.min(many, Math.floor((room + GAP) / (least + GAP))));
  return Math.max(least, Math.floor((room - (beside - 1) * GAP) / beside));
}

/** The nearest one that way. */
export function nextTo<T extends Pick<NodeSpot, "x" | "y" | "w" | "h">>(spots: readonly T[], from: T, key: string): T | null {
  const middle = (s: T) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });
  const a = middle(from);
  let [best, least]: [T | null, number] = [null, Infinity];
  for (const s of spots) {
    const b = middle(s);
    // Past its edge, so one in the same row is never "below".
    const along = key === "ArrowDown" ? s.y - (from.y + from.h) : key === "ArrowUp" ? from.y - (s.y + s.h) : key === "ArrowRight" ? s.x - (from.x + from.w) : from.x - (s.x + s.w);
    if (s === from || along < 0) continue;
    const upDown = key === "ArrowDown" || key === "ArrowUp";
    if (!upDown && Math.abs(b.y - a.y) > from.h) continue;
    const far = along * 3 + (upDown ? Math.abs(s.x - from.x) : Math.abs(b.y - a.y));
    if (far < least) [best, least] = [s, far];
  }
  return best;
}
