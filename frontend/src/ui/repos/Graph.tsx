import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { MappedRepo } from "../../../../shared/protocol.ts";
import { type Bundle, type Focus, isBundle, kindText, type Lit, litBy, shortAbout, shortName, sizeText, tiesOf, type Way } from "../../logic/repoMap.ts";
import { layout, REPO, type Spot, THING, type Wire } from "../../logic/repoMapLayout.ts";
import { HREF } from "../../logic/route.ts";
import { IconButton, Link } from "../bits.tsx";
import { goTo } from "../hooks.ts";
import { KindIcon, WAY } from "./kinds.tsx";

export const repoHref = (repo: string) => `${HREF.repos}/${encodeURIComponent(repo)}`;
/** A thing or a bundle; `repo` = only what this one does with it. */
export const thingHref = (id: string, repo?: string) => `${HREF.repos}/-/${encodeURIComponent(id)}${repo === undefined ? "" : `/${encodeURIComponent(repo)}`}`;

interface View {
  x: number;
  y: number;
  k: number;
}
const PAD = 14;
/** Room for the names of the columns. */
const TOP = 30;
const LEAST = 0.25;
const MOST = 2.5;
/** Below this the words in the boxes can't be read, so a phone starts with a part of the picture. */
const READABLE = 0.62;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const some = (names: readonly string[], most = 4) => (names.length <= most ? names.join(", ") : `${names.slice(0, most).join(", ")} and ${names.length - most} more`);

export function Graph({ repos, bundles, picked, searched, suffix = "", children }: { repos: readonly MappedRepo[]; bundles: readonly Bundle[]; picked: Focus | null; /** What fits the words in the search field. Null = nothing is typed. */ searched: { repos: string[]; things: string[] } | null; /** Kept behind every address. */ suffix?: string; /** Lies over the bottom of the picture. */ children?: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<{ focus: Focus; x: number; y: number } | null>(null);
  /** `start` = nobody moved it yet; `all` = the whole picture, also when the words get too small. */
  const [view, setView] = useState<View | "start" | "all">("start");
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!box) return;
    const look = () => box.clientWidth > 0 && setSize({ w: box.clientWidth, h: box.clientHeight });
    look();
    const watcher = new ResizeObserver(look);
    watcher.observe(box);
    return () => watcher.disconnect();
  }, [box]);

  const shape = size ? Math.round(Math.max(0.6, (size.w - 2 * PAD) / Math.max(1, size.h - TOP - PAD)) * 20) / 20 : 1;
  const ties = useMemo(() => tiesOf(bundles), [bundles]);
  const picture = useMemo(() => layout(repos.map((r) => r.name), bundles, ties, shape), [repos, bundles, ties, shape]);
  const spots = useMemo(() => new Map(picture.spots.map((s) => [s.id, s])), [picture]);
  const bundleOf = useMemo(() => new Map(bundles.map((b) => [b.id, b])), [bundles]);
  const repoOf = useMemo(() => new Map(repos.map((r) => [r.name, r])), [repos]);
  const kinds = useMemo(() => [...new Set(bundles.map((b) => b.kind))].map((kind) => ({ kind, n: bundles.reduce((sum, b) => sum + (b.kind === kind ? b.things.length : 0), 0) })).sort((a, b) => b.n - a.n), [bundles]);

  const focus = over?.focus ?? picked;
  const lit = useMemo<Lit | null>(() => {
    if (focus) return litBy(focus, bundles);
    if (!searched) return null;
    // The things with who uses them; of the repos only the boxes, or half the picture would stay bright.
    const all: Lit = { repos: new Set(searched.repos), bundles: new Map(), ties: new Map() };
    for (const thing of searched.things) {
      const one = litBy({ thing }, bundles);
      for (const r of one.repos) all.repos.add(r);
      for (const [id, ids] of one.bundles) all.bundles.set(id, new Set([...(all.bundles.get(id) ?? []), ...ids]));
      for (const [id, way] of one.ties) all.ties.set(id, (all.ties.get(id) ?? way) === way ? way : "both");
    }
    return all;
  }, [focus, bundles, searched]);

  const whole = size && { k: Math.min(1.25, (size.w - 2 * PAD) / picture.width, (size.h - TOP - PAD) / Math.max(1, picture.height)) };
  const middle = (k: number): View => ({ k, x: (size!.w - picture.width * k) / 2, y: Math.max(TOP, TOP + (size!.h - TOP - PAD - picture.height * k) / 2) });
  /** In the middle, but no more empty room beside the picture than needed. */
  const centreOf = (spot: Spot, k: number): View => {
    const inside = (at: number, room: number, long: number, before: number) => (long * k < room - before - PAD ? before + (room - before - PAD - long * k) / 2 : Math.max(room - PAD - long * k, Math.min(before, at)));
    return { k, x: inside(size!.w / 2 - (spot.x + spot.w / 2) * k, size!.w, picture.width, PAD), y: inside(size!.h / 2 - (spot.y + spot.h / 2) * k, size!.h, picture.height, TOP) };
  };
  const pickedSpot = picked && ("bundle" in picked ? spots.get(picked.bundle) : "repo" in picked ? spots.get(picked.repo) : picture.spots.find((s) => bundleOf.get(s.id)?.things.some((t) => t.id === picked.thing)));
  const now: View | null = !size || !whole ? null : typeof view === "object" ? view : view === "all" || whole.k >= READABLE ? middle(whole.k) : pickedSpot ? centreOf(pickedSpot, READABLE) : { k: READABLE, x: PAD, y: TOP };
  const nowRef = useRef(now);
  nowRef.current = now;

  const zoom = (by: number, at?: { x: number; y: number }) => {
    const v = nowRef.current;
    if (!v || !size) return;
    const k = Math.min(MOST, Math.max(LEAST, v.k * by));
    const { x, y } = at ?? { x: size.w / 2, y: size.h / 2 };
    setView({ k, x: x - ((x - v.x) / v.k) * k, y: y - ((y - v.y) / v.k) * k });
  };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    if (!box) return;
    // The browser would scroll or zoom the page.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const { left, top } = box.getBoundingClientRect();
      const lines = e.deltaMode === 1 ? 16 : 1;
      zoomRef.current(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * lines)) * (e.ctrlKey ? 0.01 : 0.003)), { x: e.clientX - left, y: e.clientY - top });
    };
    box.addEventListener("wheel", wheel, { passive: false });
    return () => box.removeEventListener("wheel", wheel);
  }, [box]);

  // One finger or the mouse moves it, two fingers also zoom. A press that did not move is a click on what lies there.
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (fingers.current.size === 0) moved.current = false;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const move = (e: PointerEvent) => {
    const before = fingers.current.get(e.pointerId);
    const v = nowRef.current;
    if (!before || !v || !box) return;
    const [dx, dy] = [e.clientX - before.x, e.clientY - before.y];
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    if (!moved.current) {
      moved.current = true;
      setDragging(true);
      setOver(null);
    }
    if (!box.hasPointerCapture(e.pointerId)) box.setPointerCapture(e.pointerId);
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!other) return setView({ ...v, x: v.x + dx, y: v.y + dy });
    const { left, top } = box.getBoundingClientRect();
    const by = Math.hypot(e.clientX - other.x, e.clientY - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
    const k = Math.min(MOST, Math.max(LEAST, v.k * by));
    const [was, is] = [{ x: (before.x + other.x) / 2 - left, y: (before.y + other.y) / 2 - top }, { x: (e.clientX + other.x) / 2 - left, y: (e.clientY + other.y) / 2 - top }];
    setView({ k, x: is.x - ((was.x - v.x) / v.k) * k, y: is.y - ((was.y - v.y) / v.k) * k });
  };
  const up = (e: PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (fingers.current.size === 0) setDragging(false);
  };

  /** Reached with Tab, maybe while it lies outside what is shown. */
  const show = (spot: Spot) => {
    setOver(null);
    const v = nowRef.current;
    if (!v || !size) return;
    const [x, y] = [v.x + spot.x * v.k, v.y + spot.y * v.k];
    if (x < 0 || y < TOP || x + spot.w * v.k > size.w || y + spot.h * v.k > size.h) setView(centreOf(spot, v.k));
  };
  const point = (next: Focus) => ({
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || dragging || !box) return;
      const { left, top } = box.getBoundingClientRect();
      setOver({ focus: next, x: e.clientX - left, y: e.clientY - top });
    },
    onPointerLeave: () => setOver(null),
  });
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && picked) goTo(HREF.repos + suffix);
    else if (e.target !== box) return;
    else if (e.key === "+" || e.key === "=") zoom(1.25);
    else if (e.key === "-") zoom(0.8);
    else if (e.key === "0") setView("all");
    else if (e.key.startsWith("Arrow") && nowRef.current) {
      const v = nowRef.current;
      setView({ ...v, x: v.x + (e.key === "ArrowLeft" ? 60 : e.key === "ArrowRight" ? -60 : 0), y: v.y + (e.key === "ArrowUp" ? 60 : e.key === "ArrowDown" ? -60 : 0) });
    } else return;
    e.preventDefault();
  };

  const seen = (kind: string) => !off.has(kind);
  const wayOf = (w: Wire): Way | null => (!seen(bundleOf.get(w.bundle)!.kind) ? null : (lit?.ties.get(w.id) ?? (lit ? null : w.way)));
  const shown = picture.wires.filter((w) => seen(bundleOf.get(w.bundle)!.kind));
  const calm = shown.length > 40;
  const used = off.size === 0 ? null : new Set(shown.map((w) => w.repo));
  // Lit lines last, so no pale one lies over them.
  const wires = lit ? [...picture.wires].sort((a, b) => Number(wayOf(a) !== null) - Number(wayOf(b) !== null)) : picture.wires;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-1.5 text-sm">
        <div role="group" aria-label="What to show" className="flex flex-wrap gap-1.5 max-lg:w-full max-lg:flex-nowrap max-lg:overflow-x-auto">
          {kinds.map(({ kind, n }) => (
            <button key={kind} type="button" aria-pressed={seen(kind)} title={seen(kind) ? "Shown. Click to hide." : "Hidden. Click to show."} onClick={() => setOff((was) => new Set(was.has(kind) ? [...was].filter((k) => k !== kind) : [...was, kind]))} className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 ${seen(kind) ? "border-edge bg-card" : "border-dashed border-line text-quiet line-through opacity-70"}`}>
              <KindIcon kind={kind} />
              {plural(n, kindText(kind, 1), kindText(kind, 2))}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <ul aria-label="What the lines mean" className="flex flex-wrap gap-x-3.5 text-xs text-quiet">
          <Legend way="writes">writes</Legend>
          <Legend way="reads">reads</Legend>
          <Legend way="both">writes and reads</Legend>
        </ul>
      </div>
      <div
        ref={setBox}
        role="group"
        tabIndex={0}
        aria-label="Picture of how the repos are connected. Arrow keys move it, plus and minus zoom, 0 shows all. Tab goes through what is in it."
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        onClickCapture={(e) => {
          if (!moved.current) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => e.target === box && picked && goTo(HREF.repos + suffix)}
        className={`relative min-h-0 flex-1 touch-none overflow-clip select-none ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
      >
        {now && picture.spots.length === 0 && <p className="absolute inset-0 m-auto h-fit max-w-[44ch] p-6 text-center text-quiet">None of these repos shares anything with another one, as far as is written down. What they share stands in the file repo.yml of each repo, under “connections”.</p>}
        {now && picture.spots.length > 0 && (
          <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ width: picture.width, height: picture.height, transform: `translate(${now.x}px, ${now.y}px) scale(${now.k})` }}>
            {(["Mostly send data", "What they share", "Mostly read data"] as const).map((text, i) => (
              <p key={text} className="absolute text-center text-sm font-medium text-quiet" style={{ top: -26, left: [0, (picture.width - THING.w) / 2, picture.width - REPO.w][i], width: i === 1 ? THING.w : REPO.w }}>
                {text}
              </p>
            ))}
            <svg width={picture.width} height={picture.height} className="absolute inset-0 overflow-visible">
              <defs>
                {(["writes", "reads", "both"] as const).map((w) => (
                  <marker key={w} id={`map-${w}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                    <path d="M0 .5 8 4 0 7.5z" className={WAY[w].fill} />
                  </marker>
                ))}
              </defs>
              {wires.map((w) => {
                const way = wayOf(w);
                // Most of it goes from left to right; what goes the other way stays in the background until something is picked.
                const back = way !== "both" && (way === "reads") === w.x1 < w.x2;
                const bend = (w.x2 - w.x1) * 0.5;
                const d = `M${w.x1} ${w.y1}C${w.x1 + bend} ${w.y1} ${w.x2 - bend} ${w.y2} ${w.x2} ${w.y2}`;
                const bundle = bundleOf.get(w.bundle)!;
                if (way === null) return seen(bundle.kind) && <path key={w.id} d={d} fill="none" strokeWidth="1" className="stroke-edge opacity-20" />;
                const line = <path d={d} fill="none" strokeWidth={lit ? 2 : 1.3} markerStart={way === "writes" ? undefined : `url(#map-${way})`} markerEnd={way === "reads" ? undefined : `url(#map-${way})`} className={`${WAY[way].line} ${lit ? "" : !calm ? "opacity-80" : back ? "opacity-25" : way === "both" ? "opacity-45" : "opacity-65"}`} />;
                const href = thingHref(w.bundle, w.repo) + suffix;
                return (
                  <a
                    key={w.id}
                    href={href}
                    // Without a pick there are a hundred: the boxes and the list say the same.
                    tabIndex={picked ? 0 : -1}
                    aria-label={`${shortName(w.repo)} ${way === "both" ? "writes and reads" : way} ${bundle.name}, ${sizeText(bundle)}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return;
                      e.preventDefault();
                      goTo(href);
                    }}
                    className="pointer-events-auto outline-none [&:focus-visible>path:last-child]:stroke-[4.5]"
                    onFocus={() => setOver(null)}
                    {...point({ bundle: w.bundle, repo: w.repo })}
                  >
                    <path d={d} fill="none" stroke="transparent" strokeWidth="9" />
                    {line}
                  </a>
                );
              })}
            </svg>
            {picture.spots.map((s) => (s.is === "repo" ? <RepoBox key={s.id} spot={s} repo={repoOf.get(s.id)!} pale={lit !== null ? !lit.repos.has(s.id) : used !== null && !used.has(s.id)} on={picked !== null && "repo" in picked && !("bundle" in picked) && picked.repo === s.id} href={repoHref(s.id) + suffix} onSeen={() => show(s)} {...point({ repo: s.id })} /> : seen(bundleOf.get(s.id)!.kind) && <ThingBox key={s.id} spot={s} bundle={bundleOf.get(s.id)!} count={lit?.bundles.get(s.id)?.size ?? null} pale={lit !== null && !lit.bundles.has(s.id)} on={s === pickedSpot} href={thingHref(s.id) + suffix} onSeen={() => show(s)} {...point({ bundle: s.id })} />))}
          </div>
        )}
        {over && size && <Card at={over} size={size} text={cardOf(over.focus, bundleOf, repoOf, lit)} />}
        {children}
      </div>
      <div className="flex items-center gap-3 border-t border-line py-1 pr-2 pl-4">
        <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-1 text-sm text-quiet max-lg:flex-nowrap max-lg:overflow-x-auto max-lg:whitespace-nowrap">
          {picture.alone.length > 0 && "Not connected:"}
          {picture.alone.map((name) => (
            <Link key={name} href={repoHref(name) + suffix} className={`shrink-0 rounded-md border border-dashed border-edge px-2.5 py-0.5 text-ink hover:bg-hover ${picked && "repo" in picked && picked.repo === name ? "bg-picked" : ""}`}>
              {shortName(name)}
            </Link>
          ))}
        </p>
        <div role="group" aria-label="Size of the picture" className="flex shrink-0 items-center">
          <IconButton icon="minus" label="Smaller" onClick={() => zoom(0.8)} />
          <IconButton icon="plus" label="Bigger" onClick={() => zoom(1.25)} />
          <button type="button" onClick={() => setView("all")} className="min-h-8 rounded-md px-2.5 text-sm text-quiet hover:bg-raised hover:text-ink">
            Show all
          </button>
        </div>
      </div>
    </div>
  );
}

const Legend = ({ way, children }: { way: Way; children: string }) => (
  <li className="inline-flex items-center gap-1.5">
    <svg aria-hidden width="30" height="10" viewBox="0 0 30 10">
      <path d={way === "both" ? "M7 5h16" : "M1 5h22"} strokeWidth="1.8" className={WAY[way].line} />
      <path d="M22 1.2 29.5 5 22 8.8z" className={WAY[way].fill} />
      {way === "both" && <path d="M8 1.2.5 5 8 8.8z" className={WAY[way].fill} />}
    </svg>
    {children}
  </li>
);

interface BoxProps {
  spot: Spot;
  pale: boolean;
  on: boolean;
  href: string;
  onSeen: () => void;
  onPointerEnter: (e: PointerEvent) => void;
  onPointerLeave: () => void;
}
const place = ({ x, y, w, h }: Spot) => ({ left: x, top: y, width: w, height: h });

function RepoBox({ spot, repo, pale, on, href, onSeen, ...point }: BoxProps & { repo: MappedRepo }) {
  return (
    <Link href={href} draggable={false} style={place(spot)} aria-current={on ? "true" : undefined} aria-label={`${shortName(repo.name)}. ${repo.summary} Connected to ${plural(repo.near.length, "repo")}.`} onFocus={(e) => e.currentTarget.matches(":focus-visible") && onSeen()} className={`pointer-events-auto absolute flex flex-col justify-center rounded-lg border px-3 hover:border-accent ${on ? "border-accent bg-picked ring-1 ring-accent" : "border-edge bg-card"} ${pale ? "opacity-30" : ""}`} {...point}>
      <span className="truncate text-base leading-[19px] font-medium">{shortName(repo.name)}</span>
      <span className="line-clamp-2 text-xs leading-[15px] text-quiet">{shortAbout(repo.summary)}</span>
    </Link>
  );
}

function ThingBox({ spot, bundle, count, pale, on, href, onSeen, ...point }: BoxProps & { bundle: Bundle; /** How many of its things what is picked has to do with. */ count: number | null }) {
  const n = bundle.things.length;
  return (
    <Link href={href} draggable={false} style={place(spot)} aria-current={on ? "true" : undefined} aria-label={`${bundle.name}, ${sizeText(bundle)}. ${bundle.writers.length === 0 ? "None of these repos writes it" : `Written by ${bundle.writers.map(shortName).join(", ")}`}. Read by ${bundle.readers.map(shortName).join(", ") || "nobody"}.`} onFocus={(e) => e.currentTarget.matches(":focus-visible") && onSeen()} className={`pointer-events-auto absolute flex items-center gap-1.5 rounded-md border px-2.5 hover:border-accent ${on ? "border-accent bg-picked ring-1 ring-accent" : `bg-raised ${bundle.writers.length === 0 ? "border-dashed border-edge" : "border-line"}`} ${pale ? "opacity-30" : ""}`} {...point}>
      <KindIcon kind={bundle.kind} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{bundle.name}</span>
      <span className="shrink-0 text-xs text-quiet">{n === 1 || bundle.kind === "API" ? kindText(bundle.kind, 1) : count === null || count === n ? sizeText(bundle) : `${count} of ${n}`}</span>
    </Link>
  );
}

function cardOf(focus: Focus, bundles: ReadonlyMap<string, Bundle>, repos: ReadonlyMap<string, MappedRepo>, lit: Lit | null): { title: string; lines: string[] } {
  if ("bundle" in focus) {
    const b = bundles.get(focus.bundle)!;
    if (!focus.repo) return { title: `${b.name}: ${sizeText(b)}`, lines: [b.writers.length === 0 ? "None of these repos writes it" : `Written by ${some(b.writers.map(shortName))}`, `Read by ${some(b.readers.map(shortName)) || "nobody here"}`, ...(b.things.length > 1 ? [some(b.things.map((t) => lastWord(t.name)), 6)] : [])] };
    const mine = b.things.filter((t) => t.writers.includes(focus.repo!) || t.readers.includes(focus.repo!));
    const [writes, reads] = [mine.filter((t) => t.writers.includes(focus.repo!)), mine.filter((t) => t.readers.includes(focus.repo!))];
    const what = repos.get(focus.repo)?.things.find((t) => t.id === mine[0]?.id)?.what;
    const about = mine.length === 1 && what ? [what] : [];
    if (writes.length === mine.length && reads.length === mine.length) return { title: `${shortName(focus.repo)} writes and reads ${b.name}`, lines: [...(mine.length > 1 ? [some(mine.map((t) => lastWord(t.name)), 6)] : []), ...about] };
    if (writes.length === 0 || reads.length === 0) return { title: `${shortName(focus.repo)} ${writes.length === 0 ? "reads" : "writes"} ${b.name}`, lines: [...(mine.length > 1 ? [`${sizeText({ kind: b.kind, things: mine })}: ${some(mine.map((t) => lastWord(t.name)), 6)}`] : []), ...about] };
    const say = (verb: string, list: typeof writes) => (list.length === 0 ? [] : [`${verb} ${some(list.map((t) => lastWord(t.name)), 6)}`]);
    return { title: `${shortName(focus.repo)} and ${b.name}`, lines: [...say("Writes", writes), ...say("Reads", reads)] };
  }
  if ("thing" in focus) return { title: focus.thing, lines: [] };
  const r = repos.get(focus.repo)!;
  const [to, from] = [r.near.filter((n) => n.gives.length > 0).length, r.near.filter((n) => n.takes.length > 0).length];
  return { title: r.name, lines: [r.summary, `Sends data to ${plural(to, "repo")} and gets data from ${from}${lit ? `, through ${plural(lit.bundles.size, "shared thing")}` : ""}.`] };
}
/** "comments" of "demo-bronze-{env}.reddit.comments". */
const lastWord = (name: string) => name.split(".").at(-1)!;

function Card({ at, size, text }: { at: { x: number; y: number }; size: { w: number; h: number }; text: { title: string; lines: string[] } }) {
  const w = 300;
  const low = at.y > size.h * 0.6;
  return (
    <div aria-hidden className="pointer-events-none absolute z-10 flex flex-col gap-1 rounded-lg border border-line bg-float px-3 py-2.5 text-sm shadow-float" style={{ width: w, left: Math.max(8, Math.min(size.w - w - 8, at.x + (at.x > size.w / 2 ? -w - 24 : 24))), ...(low ? { bottom: size.h - at.y + 14 } : { top: at.y + 14 }) }}>
      <p className="font-medium [overflow-wrap:anywhere]">{text.title}</p>
      {text.lines.map((l) => (
        <p key={l} className="line-clamp-4 text-quiet [overflow-wrap:anywhere]">
          {l}
        </p>
      ))}
    </div>
  );
}

/** What the address names. */
export function focusOf(rest: readonly string[]): Focus | null {
  const [first, second, third] = rest;
  if (first === undefined) return null;
  if (first !== "-") return { repo: first };
  if (second === undefined) return null;
  return isBundle(second) ? { bundle: second, repo: third ?? null } : { thing: second };
}
