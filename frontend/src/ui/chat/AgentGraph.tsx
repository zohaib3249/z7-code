import { STATE } from "../../../../shared/states.ts";
import { use, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { clock } from "../../../../shared/clock.ts";
import type { HelperLine, MethodResult, Thread } from "../../../../shared/protocol.ts";
import { type AgentNode, anyWorks, count, layoutTree, nextTo, type NodeSpot, type TreePicture, treesOf } from "../../logic/agentGraph.ts";
import { lastWord } from "../../logic/letters.ts";
import { HELPER_STATE, mainAgent, taskText, worksAlone, usedText } from "../../logic/helpers.ts";
import { partAgent } from "../../logic/parts.ts";
import { modelWords } from "../../logic/models.ts";
import { chatMark } from "../../logic/sidebar.ts";
import type { ProviderView } from "../../../../shared/providers.ts";
import { useWho } from "../../logic/who.ts";
import { Past, useMarkText, useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { ModelMark } from "../ModelPicker.tsx";

type State = HelperLine["state"];
export const TONE: Record<State, string> = { working: "text-good", needs: "text-ask", failed: "text-bad", done: "text-quiet", stopped: "text-quiet" };
const DOT: Record<State, string> = { working: "bg-good animate-pulse motion-reduce:animate-none", needs: "bg-ask", failed: "bg-bad", done: "bg-quiet/60", stopped: "border border-quiet" };
/** The mark of a chat, as that of an agent. */
export const PART = { ask: "needs", bad: "failed", busy: "working", done: "done", quiet: "stopped" } as const;

/** How the user left it, per chat, for when they come back from an agent. */
interface Left {
  top: number;
  side: number;
  fit: boolean;
  /** Messages the user opened or closed, and those that were open because they were the newest. */
  open: Map<string, boolean>;
  /** The one they went to. */
  went: string | null;
}
const left = new Map<string, Left>();
function leftAt(threadId: string): Left {
  let l = left.get(threadId);
  if (!l) left.set(threadId, (l = { top: 0, side: 0, fit: false, open: new Map(), went: null }));
  return l;
}

const PAD = 20;
const SMALLEST = 0.35;
const agents = (n: number) => (n === 1 ? "1 agent" : `${n} agents`);
function when(ms: number): string {
  const [at, today] = [new Date(ms), new Date()];
  return at.toDateString() === today.toDateString() ? clock(at) : `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${clock(at)}`;
}

/** Who started whom. The newest message is on top and open; those before it can be opened. */
export function AgentGraph({ thread, repo, list, providers, onOpen, toChat, tools }: { providers: readonly ProviderView[]; thread: Thread; /** Its own repo; null = it has none. */ repo: string | null; list: MethodResult<"helpers.list">; onOpen: (id: string) => void; toChat: () => void; /** The bar above, with room for the button of the picture. */ tools: (more: ReactNode) => ReactNode }) {
  const who = useWho();
  const mine = leftAt(thread.id);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState(mine.fit);
  const [, redraw] = useState(0);
  const clockNow = useNow(1000);
  const now = use(Past) ? null : clockNow;
  const trees = useMemo(() => treesOf(list).reverse(), [list]);
  // One that was open as the newest stays so when the next comes.
  const newest = trees[0]?.id;
  if (newest !== undefined && !mine.open.has(newest)) mine.open.set(newest, true);
  const isOpen = (id: string) => mine.open.get(id) === true || trees.length === 1;

  useLayoutEffect(() => {
    const el = box.current!;
    const look = () => el.clientWidth > 0 && setSize((was) => (was?.w === el.clientWidth && was.h === el.clientHeight ? was : { w: el.clientWidth, h: el.clientHeight }));
    look();
    const watcher = new ResizeObserver(look);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  const room = size === null ? 0 : size.w - 2 * PAD;
  const opened = trees.filter((t) => isOpen(t.id));
  const openIds = opened.map((t) => t.id).join(" ");
  const at = (k: number) => opened.map((t) => layoutTree(t, room / k));
  const full = useMemo(() => (room > 0 ? at(1) : []), [trees, room, openIds]);
  /** Closed ones, and what is between them. */
  const rest = 2 * PAD + (trees.length - opened.length) * 60 + (opened.length - 1) * 33;
  const isFull = (all: TreePicture[], k: number) => all.every((p) => p.width * k <= room + 1) && all.reduce((sum, p) => sum + p.height * k, 0) + rest <= (size?.h ?? 0);
  const fits = full.length === 0 || isFull(full, 1);
  const { k, pictures } = useMemo(() => {
    if (!fit || fits) return { k: 1, pictures: full };
    // Smaller nodes also stand more beside each other, so it is tried step by step.
    let k = 0.95;
    while (k > SMALLEST && !isFull(at(k), k)) k -= 0.05;
    return { k, pictures: at(k) };
  }, [full, fit, fits, size]);

  const ready = size !== null;
  useLayoutEffect(() => {
    if (!ready) return;
    box.current!.scrollTo(mine.side, mine.top);
    const node = mine.went === null ? null : box.current!.querySelector<HTMLElement>(`[data-node="${CSS.escape(mine.went)}"]`);
    mine.went = null;
    node?.focus({ preventScroll: true });
  }, [ready, mine]);

  const toggle = (id: string) => {
    mine.open.set(id, !isOpen(id));
    redraw((n) => n + 1);
  };
  const open = (node: string, agent = node) => {
    mine.went = node;
    onOpen(agent);
  };
  const empty = list.helpers.length === 0 && list.parts.length === 0;
  return (
    <>
      {tools(
        !fits && (
          <button type="button" aria-pressed={fit} title={fit ? "Back to a size that is easy to read" : "Make it smaller, to see more of it at once"} onClick={() => ((mine.fit = !fit), setFit(!fit))} className="min-h-8 rounded-md px-2.5 text-sm text-quiet hover:bg-hover hover:text-ink">
            {fit ? "Full size" : "Fit"}
          </button>
        ),
      )}
      <div ref={box} onScroll={(e) => ([mine.top, mine.side] = [e.currentTarget.scrollTop, e.currentTarget.scrollLeft])} className="min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]">
        <div className="flex min-w-fit flex-col gap-4 p-5">
          {ready &&
            trees.map((t, i) => {
              const picture = pictures[opened.indexOf(t)];
              const fold = trees.length > 1 ? { open: picture !== undefined, toggle: () => toggle(t.id) } : null;
              return (
                <section key={t.id} aria-label={`Message from ${when(t.start)}`} className={i > 0 ? "border-t border-line pt-4" : ""}>
                  {picture ? <Tree root={t} picture={picture} k={k} now={now} waits={Boolean(thread.waitsFor?.length)} main={mainAgent(thread)} model={thread.model} providers={providers} repo={repo} fold={fold} open={open} toChat={toChat} /> : <Closed root={t} toggle={() => toggle(t.id)} />}
                </section>
              );
            })}
          {empty && <p className="ml-9 max-w-[46ch] rounded-lg border border-dashed border-edge px-3 py-2.5 text-sm text-quiet">{worksAlone(who) ? `${who} works alone here, it starts no other agents.` : "No other agents yet. When the main agent starts one, it shows up here with a line from the one that started it. You can open it, see what it does and write to it."}</p>}
        </div>
      </div>
    </>
  );
}

interface TreeProps {
  /** The main agent only waits for those it started. */
  waits: boolean;
  now: number | null;
  main: string;
  /** The one the chat has now. */
  model: string;
  providers: readonly ProviderView[];
  repo: string | null;
  /** Null: the only message, always open. */
  fold: { open: boolean; toggle: () => void } | null;
  /** `agent` = what it is in the address, where that is something else. */
  open: (node: string, agent?: string) => void;
  toChat: () => void;
}

function Tree({ root, picture, k, ...p }: TreeProps & { root: AgentNode; picture: TreePicture; k: number }) {
  const { spots, wires, times, width, height } = picture;
  const at = useMemo(() => new Map(spots.map((s) => [s.node.id, s])), [spots]);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!e.key.startsWith("Arrow") || e.metaKey || e.ctrlKey || e.altKey) return;
    const from = at.get((e.target as HTMLElement).dataset.node ?? "");
    if (!from) return;
    e.preventDefault();
    const to = nextTo(spots.filter((s) => s.node.is !== "you" || p.fold), from, e.key);
    if (to) e.currentTarget.querySelector<HTMLElement>(`[data-node="${CSS.escape(to.node.id)}"]`)?.focus();
  };
  const branch = (n: AgentNode): ReactNode => (
    <li key={n.id}>
      <Node spot={at.get(n.id)!} {...p} />
      {n.kids.length > 0 && <ul aria-label={n.is === "you" ? "Answered by" : "Started by it"}>{n.kids.map(branch)}</ul>}
    </li>
  );
  return (
    <div style={{ width: width * k, height: height * k }}>
      <div onKeyDown={keys} className="relative origin-top-left" style={{ width, height, transform: k === 1 ? undefined : `scale(${k})` }}>
        <svg aria-hidden width={width} height={height} className="pointer-events-none absolute inset-0 overflow-visible">
          {/* Those that work last, so no grey line lies over them. Pale as a whole: lines that run together would get darker. */}
          {[false, true].map((works) => (
            <g key={String(works)} className={works ? "fill-good stroke-good" : "fill-quiet stroke-quiet opacity-60"}>
              {wires
                .filter((w) => w.works === works)
                .map((w) => (
                  <g key={w.id}>
                    <path d={line(w)} fill="none" strokeWidth={works ? 1.5 : 1.2} />
                    <path d={`M${w.x2 - 3.5} ${w.y2 - 6.5}L${w.x2} ${w.y2 - 0.5}L${w.x2 + 3.5} ${w.y2 - 6.5}z`} stroke="none" />
                  </g>
                ))}
            </g>
          ))}
        </svg>
        {times.map((t) => (
          <span key={t.id} aria-hidden className="absolute text-xs whitespace-nowrap text-quiet tabular-nums" style={{ left: t.x, top: t.y }}>
            {[t.then && "Then", t.at !== null && when(t.at)].filter(Boolean).join(", ")}
          </span>
        ))}
        <ul aria-label="Who started whom">{branch(root)}</ul>
      </div>
    </div>
  );
}

function line({ x1, y1, turn, x2, y2 }: TreePicture["wires"][number]): string {
  if (x1 === x2) return `M${x1} ${y1}V${y2 - 5}`;
  const r = 6;
  return `M${x1} ${y1}V${turn - r}Q${x1} ${turn} ${x1 + r} ${turn}H${x2 - r}Q${x2} ${turn} ${x2} ${turn + r}V${y2 - 5}`;
}

const BOX = "absolute flex flex-col rounded-lg border border-edge bg-card px-2.5 py-2 text-left";
const PRESS = "hover:border-quiet hover:bg-hover";

function Node({ spot: { node: n, x, y, w, h }, now, waits, main, model, providers, repo, fold, open, toChat }: TreeProps & { spot: NodeSpot }) {
  const place = { left: x, top: y, width: w, height: h };
  switch (n.is) {
    case "you":
      return fold ? (
        <button type="button" data-node={n.id} aria-expanded onClick={fold.toggle} className={`${BOX} bg-raised! ${PRESS}`} style={place}>
          <Message n={n} open lines={h > 60 ? 2 : 1} />
        </button>
      ) : (
        <div className={`${BOX} bg-raised!`} style={place}>
          <Message n={n} open={null} lines={h > 60 ? 2 : 1} />
        </div>
      );
    case "main":
      return (
        <button type="button" data-node={n.id} title="Go to the chat" onClick={toChat} className={`${BOX} ${PRESS}`} style={place}>
          <Top name={main} state={n.ask.state} words={waits && n.ask.state === "working" ? STATE.waiting : undefined} />
          {n.repos.length > 0 && <span className="truncate text-xs">{[repo, ...n.repos].filter(Boolean).join(" + ")}</span>}
          <ModelMark providers={providers} model={n.ask.model ?? model} />
          <span className="truncate text-xs text-quiet tabular-nums">{["Main agent", usedText({ ...n.ask, tokens: null }, now)].filter(Boolean).join(", ")}</span>
        </button>
      );
    case "agent": {
      const word = lastWord(n.helper);
      const inside = (
        <>
          <span className="truncate text-sm font-medium">{n.helper.title}</span>
          <span className={`${word === null ? "line-clamp-2" : "line-clamp-1"} text-xs [overflow-wrap:anywhere]`}>{taskText(n.helper)}</span>
          {word !== null && <span className="truncate text-xs text-quiet">{word}</span>}
          <ModelMark providers={providers} model={n.helper.model} className="mt-auto" />
          <span className={`flex w-full items-center gap-2 ${n.helper.model === null ? "mt-auto" : ""}`}>
            <span className="min-w-0 flex-1 truncate text-xs text-quiet tabular-nums">{n.earlier ? when(Date.parse(n.helper.startedAt)) : usedText(n.helper, now)}</span>
            <StateMark state={n.helper.state} words={n.helper.waits ? STATE.waiting : undefined} />
          </span>
        </>
      );
      const all = { "data-node": n.id, title: [`${n.helper.title}: ${taskText(n.helper)}`, word, n.helper.model !== null && modelWords(providers, n.helper.model), n.earlier && "Open what it did before"].filter(Boolean).join("\n"), className: `${BOX} ${n.earlier ? "border-dashed" : ""} ${PRESS}`, style: place };
      return (
        <button type="button" {...all} onClick={() => open(n.id, n.threadId === null ? n.helper.id : partAgent(n.threadId, n.helper.id))}>
          {inside}
        </button>
      );
    }
    case "repo": {
      const mark = chatMark(n.part);
      return (
        <button type="button" data-node={n.id} onClick={() => open(n.id, n.part.threadId)} title={`${n.part.repo}: ${n.part.title}`} className={`${BOX} ${PRESS}`} style={place}>
          <Top name={n.part.repo} state={mark ? PART[mark.tone] : null} words={mark?.text} />
          <span className="line-clamp-2 text-xs [overflow-wrap:anywhere]">{n.part.title}</span>
          <span className="mt-auto truncate font-mono text-xs text-quiet">{n.part.branch ?? "Its own copy"}</span>
        </button>
      );
    }
  }
}

const Top = ({ name, state, words }: { name: string; state: State | null; words?: string | undefined }) => (
  <span className="flex w-full items-center gap-2">
    <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
    {state && <StateMark state={state} words={words} />}
  </span>
);
const StateMark = ({ state, words = HELPER_STATE[state] }: { state: State; words?: string | undefined }) => {
  const textOf = useMarkText();
  return (
    <span className={`flex shrink-0 items-center gap-1.5 text-xs ${TONE[state]}`}>
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[state]}`} />
      {textOf({ text: words, tone: state === "needs" ? "ask" : "quiet" })}
    </span>
  );
};

/** `open` = null: it can't be closed. */
function Message({ n, open, lines }: { n: AgentNode & { is: "you" }; open: boolean | null; lines: 1 | 2 }) {
  const { source, text } = n.ask;
  const who = source === "delegated_result" ? "From another chat" : source === "schedule" || source === "pr_watch" ? "Automation" : "You";
  return (
    <>
      <span className="flex w-full items-center gap-2">
        {open !== null && <Icon name="right" size={12} className={`shrink-0 text-quiet ${open ? "rotate-90" : ""}`} />}
        <span className="text-sm font-medium">{who}</span>
        <span className="text-xs text-quiet tabular-nums">{when(n.start)}</span>
        {open === false && (
          <span className="ml-auto flex items-center gap-3 text-xs text-quiet">
            {agents(count(n))}
            {anyWorks(n) && <StateMark state="working" />}
          </span>
        )}
      </span>
      <span className={`text-xs [overflow-wrap:anywhere] ${lines === 1 ? "line-clamp-1" : "line-clamp-2"}`}>{text}</span>
    </>
  );
}

const Closed = ({ root, toggle }: { root: AgentNode; toggle: () => void }) =>
  root.is === "you" && (
    <button type="button" aria-expanded={false} onClick={toggle} className="flex w-full flex-col rounded-lg px-2.5 py-1 text-left hover:bg-hover">
      <Message n={root} open={false} lines={1} />
    </button>
  );
