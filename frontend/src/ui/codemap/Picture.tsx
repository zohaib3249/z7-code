import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { bend, layout, type Spot, under, WORLD } from "../../logic/codeTree.ts";
import { isStill } from "../../logic/look.ts";
import { colour, isDark, onTheme } from "../../logic/theme.ts";
import { IconButton } from "../bits.tsx";

const HUES = [265, 165, 45, 320, 205, 95, 10, 135, 290, 65];
/** Beside them those of one repo would be hard to tell apart. */
const hueOf = (group: number, light: number, much: number, alpha = 1) => (group < 0 ? `oklch(${light} 0.01 260 / ${alpha})` : `oklch(${light} ${much} ${HUES[group % HUES.length]} / ${alpha})`);
const MOST_ZOOM = 60;
const PAD = 14;

export interface Lit {
  /** What is picked. */
  file: string;
  /** Files that use it, and files it uses. */
  by: ReadonlySet<string>;
  to: ReadonlySet<string>;
}
/** The middle of what is seen, and how many pixels one step in it is. */
interface View {
  x: number;
  y: number;
  k: number;
}

/** The repo from above: folders are areas, files are dots, lines say which file uses which. */
export function Picture({ files, links, asks, at, lit, fresh, found, onFolder, onFile }: { files: readonly { path: string; parts: number }[]; links: readonly (readonly [number, number])[]; /** Over the network, or a page it leads to. */ asks: readonly (readonly [number, number])[]; /** The folder that is open. */ at: string; lit: Lit | null; /** Changed a moment ago. */ fresh: ReadonlySet<string>; /** Null = nothing is searched. */ found: ReadonlySet<string> | null; onFolder: (path: string) => void; onFile: (path: string) => void }) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [over, setOver] = useState<{ spot: Spot; x: number; y: number } | null>(null);
  const [theme, setTheme] = useState(0);
  const spots = useMemo(() => layout(files), [files]);
  const of = useMemo(() => new Map(spots.map((s) => [s.path, s])), [spots]);
  const [lines, calls] = useMemo(() => {
    const drawn = (all: typeof links) =>
      all.flatMap(([a, b]) => {
        const [from, to] = [of.get(files[a]!.path), of.get(files[b]!.path)];
        if (!from || !to) return [];
        const c = bend(of, from, to) ?? from;
        return [{ from, to, cx: (from.x + to.x) * 0.2 + c.x * 0.6, cy: (from.y + to.y) * 0.2 + c.y * 0.6 }];
      });
    return [drawn(links), drawn(asks)];
  }, [links, asks, files, of]);

  useEffect(() => {
    if (!canvas) return;
    const box = canvas.parentElement!;
    const look = () => box.clientWidth > 0 && setSize({ w: box.clientWidth, h: box.clientHeight });
    look();
    const watcher = new ResizeObserver(look);
    watcher.observe(box);
    const off = onTheme(() => setTheme((n) => n + 1));
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const again = () => setTheme((n) => n + 1);
    dark.addEventListener("change", again);
    return () => {
      watcher.disconnect();
      off();
      dark.removeEventListener("change", again);
    };
  }, [canvas]);

  const viewRef = useRef<View | null>(null);
  viewRef.current = view;
  const moving = useRef(0);
  const goTo = (to: View, slow: boolean) => {
    cancelAnimationFrame(moving.current);
    const from = viewRef.current;
    if (!from || !slow || isStill()) return setView(to);
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / 320);
      const e = 1 - (1 - t) ** 3;
      const k = from.k * (to.k / from.k) ** e;
      // By how much closer it came, so it goes straight to the place and not around it.
      const p = Math.abs(to.k - from.k) < 1e-6 ? e : (1 / from.k - 1 / k) / (1 / from.k - 1 / to.k);
      setView({ k, x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p });
      if (t < 1) moving.current = requestAnimationFrame(step);
    };
    moving.current = requestAnimationFrame(step);
  };
  /** All of it: what is in the repo, not the circle around that. */
  const all = useMemo(() => {
    const top = spots.filter((s) => s.deep === 1);
    const [l, r, t, b] = [Math.min(...top.map((s) => s.x - s.r)), Math.max(...top.map((s) => s.x + s.r)), Math.min(...top.map((s) => s.y - s.r)), Math.max(...top.map((s) => s.y + s.r))];
    return top.length > 0 ? { x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t } : { x: WORLD / 2, y: WORLD / 2, w: WORLD, h: WORLD };
  }, [spots]);
  // The line on top says what the colours mean.
  const whole = size ? Math.min(4, Math.max(0.05, Math.min((size.w - 2 * PAD) / all.w, (size.h - 2 * PAD - 44) / all.h))) : 1;
  const viewOf = (path: string): View => {
    const s = of.get(path) ?? of.get("");
    return s && size && path !== "" ? { x: s.x, y: s.y, k: Math.min(MOST_ZOOM, (Math.min(size.w, size.h) - 2 * PAD) / (2 * s.r)) } : { x: all.x, y: all.y - 12 / whole, k: whole };
  };
  const shape = `${size?.w}x${size?.h}`;
  const before = useRef("");
  useEffect(() => {
    if (!size) return;
    // Another size of the window is no journey.
    const slow = before.current === shape;
    before.current = shape;
    goTo(viewOf(at), slow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, shape]);
  // What is picked in the list beside it comes into view.
  const litFile = lit?.file ?? null;
  useEffect(() => {
    const [s, v] = [litFile === null ? undefined : of.get(litFile), viewRef.current];
    if (!s || !v || !size) return;
    const [x, y] = [(s.x - v.x) * v.k + size.w / 2, (s.y - v.y) * v.k + size.h / 2];
    if (x < 20 || y < 20 || x > size.w - 20 || y > size.h - 20) goTo(viewOf(s.above ?? ""), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [litFile]);
  useEffect(() => () => cancelAnimationFrame(moving.current), []);

  useEffect(() => {
    if (!canvas || !size || !view) return;
    const sharp = Math.min(3, devicePixelRatio || 1);
    if (canvas.width !== Math.round(size.w * sharp) || canvas.height !== Math.round(size.h * sharp)) {
      canvas.width = Math.round(size.w * sharp);
      canvas.height = Math.round(size.h * sharp);
    }
    const c = canvas.getContext("2d");
    if (!c) return;
    c.setTransform(sharp, 0, 0, sharp, 0, 0);
    c.clearRect(0, 0, size.w, size.h);
    const { k } = view;
    const X = (x: number) => (x - view.x) * k + size.w / 2;
    const Y = (y: number) => (y - view.y) * k + size.h / 2;
    const seen = (s: Spot) => X(s.x) + s.r * k > 0 && X(s.x) - s.r * k < size.w && Y(s.y) + s.r * k > 0 && Y(s.y) - s.r * k < size.h;
    const dark = isDark();
    const [ink, quiet, edge, page, accent, teal, ask] = ["ink", "quiet", "edge", "card", "accent", "teal", "ask"].map((n) => colour(n)) as [string, string, string, string, string, string, string];
    const hover = over?.spot ?? null;
    const circle = (s: Spot, r = s.r * k) => {
      c.beginPath();
      c.arc(X(s.x), Y(s.y), Math.max(0.5, r), 0, 7);
    };
    for (const s of spots) {
      if (s.files === null || s.deep === 0 || !seen(s)) continue;
      circle(s);
      c.fillStyle = hueOf(s.group, dark ? 0.7 : 0.55, 0.12, dark ? 0.07 : 0.055);
      c.fill();
      c.lineWidth = hover === s ? 2 : 1;
      c.strokeStyle = hover === s ? hueOf(s.group, dark ? 0.75 : 0.5, 0.13) : hueOf(s.group, dark ? 0.7 : 0.55, 0.1, 0.3);
      c.stroke();
    }
    const draw = (some: readonly (typeof lines)[number][], style: string, width: number) => {
      c.beginPath();
      for (const l of some) {
        c.moveTo(X(l.from.x), Y(l.from.y));
        c.quadraticCurveTo(X(l.cx), Y(l.cy), X(l.to.x), Y(l.to.y));
      }
      c.strokeStyle = style;
      c.lineWidth = width;
      c.stroke();
    };
    const pointed: Lit | null = lit ?? (hover?.files === null ? { file: hover.path, by: new Set([...lines, ...calls].filter((l) => l.to === hover).map((l) => l.from.path)), to: new Set([...lines, ...calls].filter((l) => l.from === hover).map((l) => l.to.path)) } : null);
    if (!pointed) {
      c.globalAlpha = Math.max(0.12, Math.min(0.45, 160 / Math.max(1, lines.length))) * (found ? 0.3 : 1);
      draw(lines, quiet, 1);
      c.globalAlpha = Math.max(0.2, Math.min(0.6, 220 / Math.max(1, calls.length))) * (found ? 0.3 : 1);
      draw(calls, accent, 1);
      c.globalAlpha = 1;
    }
    const me = pointed && of.get(pointed.file);
    for (const s of spots) {
      if (s.files !== null || !seen(s)) continue;
      const on = pointed ? s === me || pointed.by.has(s.path) || pointed.to.has(s.path) : !found || found.has(s.path);
      c.globalAlpha = on ? 1 : 0.22;
      circle(s, Math.max(1.4, s.r * k * 0.92));
      c.fillStyle = hueOf(s.group, dark ? 0.72 : 0.6, 0.13);
      c.fill();
      if (fresh.has(s.path)) {
        c.globalAlpha = 1;
        circle(s, Math.max(4, s.r * k + 2.5));
        c.strokeStyle = ask;
        c.lineWidth = 2;
        c.stroke();
      }
    }
    c.globalAlpha = 1;
    if (pointed && me) {
      const to = (path: string) => {
        const s = of.get(path);
        if (!s) return [];
        const b = bend(of, me, s) ?? me;
        return [{ from: me, to: s, cx: (me.x + s.x) * 0.2 + b.x * 0.6, cy: (me.y + s.y) * 0.2 + b.y * 0.6 }];
      };
      draw([...pointed.to].flatMap(to), teal, 1.4);
      draw([...pointed.by].flatMap(to), accent, 1.4);
      for (const [set, style] of [[pointed.to, teal], [pointed.by, accent]] as const) for (const p of set) {
        const s = of.get(p);
        if (!s) continue;
        circle(s, Math.max(3, s.r * k + 1));
        c.strokeStyle = style;
        c.lineWidth = 1.5;
        c.stroke();
      }
      circle(me, Math.max(5, me.r * k + 3));
      c.strokeStyle = ink;
      c.lineWidth = 2.5;
      c.stroke();
    }

    // Names, those of the bigger ones first; one that would lie over another is left out.
    const placed: [number, number, number, number][] = [];
    const font = getComputedStyle(canvas).fontFamily;
    const name = (text: string, x: number, y: number, how: { px: number; bold?: boolean; must?: boolean; plain?: boolean }) => {
      c.font = `${how.bold ? 600 : 400} ${how.px}px ${font}`;
      const w = c.measureText(text).width + 10;
      const h = how.px + 6;
      const [left, top] = [Math.max(2, Math.min(size.w - w - 2, x - w / 2)), Math.max(2, Math.min(size.h - h - 2, y - h / 2))];
      if (!how.must && placed.some(([a, b, m, n]) => left < a + m && left + w > a && top < b + n && top + h > b)) return;
      placed.push([left, top, w, h]);
      if (!how.plain) {
        c.globalAlpha = 0.86;
        c.fillStyle = page;
        c.beginPath();
        c.roundRect(left, top, w, h, 5);
        c.fill();
        c.globalAlpha = 1;
      }
      c.fillStyle = how.bold ? ink : quiet;
      c.textBaseline = "middle";
      c.textAlign = "left";
      c.fillText(text, left + 5, top + h / 2 + 0.5);
    };
    if (me) name(me.name, X(me.x), Y(me.y) - Math.max(5, me.r * k) - 13, { px: 13, bold: true, must: true });
    if (pointed) for (const p of [...pointed.by, ...pointed.to].slice(0, 40)) {
      const s = of.get(p);
      if (s && seen(s)) name(s.name, X(s.x), Y(s.y) + Math.max(3, s.r * k) + 10, { px: 11 });
    }
    const folders = spots.filter((s) => s.files !== null && s.deep > 0 && s.path !== at && s.r * k > 26 && s.r * k < Math.max(size.w, size.h) * 0.75 && seen(s));
    for (const s of folders.sort((a, b) => a.deep - b.deep || b.r - a.r)) {
      const big = s.r * k > 70;
      name(s.name, X(s.x), Y(s.y) - s.r * k + (big ? 9 : 4), { px: big ? 13 : 11, bold: big });
    }
    if (!pointed) for (const s of spots) if (s.files === null && s.r * k > 13 && seen(s) && (!found || found.has(s.path))) name(s.name, X(s.x), Y(s.y) + (s.r * k > 34 ? 0 : s.r * k + 8), { px: 11 });
    c.strokeStyle = edge;
  }, [canvas, size, view, spots, of, lines, calls, lit, over, fresh, found, theme, at]);

  const zoom = (by: number, x = (size?.w ?? 0) / 2, y = (size?.h ?? 0) / 2) => {
    const v = viewRef.current;
    if (!v || !size) return;
    cancelAnimationFrame(moving.current);
    const k = Math.min(MOST_ZOOM, Math.max(whole * 0.7, v.k * by));
    const [wx, wy] = [v.x + (x - size.w / 2) / v.k, v.y + (y - size.h / 2) / v.k];
    setView({ k, x: wx - (x - size.w / 2) / k, y: wy - (y - size.h / 2) / k });
  };
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    if (!canvas) return;
    // Only with ⌘ or two fingers: plain scrolling has to get past the picture.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const { left, top } = canvas.getBoundingClientRect();
      zoomRef.current(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.01), e.clientX - left, e.clientY - top);
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, [canvas]);

  const spotAt = (e: { clientX: number; clientY: number; pointerType?: string }): { spot: Spot | null; x: number; y: number } => {
    const v = viewRef.current;
    if (!canvas || !v || !size) return { spot: null, x: 0, y: 0 };
    const box = canvas.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    return { spot: under(spots, v.x + (x - size.w / 2) / v.k, v.y + (y - size.h / 2) / v.k, (e.pointerType === "touch" ? 12 : 5) / v.k), x, y };
  };
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (fingers.current.size === 0) moved.current = false;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const was = fingers.current.get(e.pointerId);
    const v = viewRef.current;
    if (!was || !v || !canvas) {
      if (e.pointerType !== "mouse") return;
      const { spot, x, y } = spotAt(e);
      return setOver((o) => (spot === null || spot.path === at || spot.deep === 0 ? null : o?.spot === spot && Math.hypot(o.x - x, o.y - y) < 3 ? o : { spot, x, y }));
    }
    const [dx, dy] = [e.clientX - was.x, e.clientY - was.y];
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    moved.current = true;
    setOver(null);
    cancelAnimationFrame(moving.current);
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!other) return setView({ ...v, x: v.x - dx / v.k, y: v.y - dy / v.k });
    const box = canvas.getBoundingClientRect();
    zoom(Math.hypot(e.clientX - other.x, e.clientY - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y)), (e.clientX + other.x) / 2 - box.left, (e.clientY + other.y) / 2 - box.top);
  };
  const up = (e: PointerEvent, click: boolean) => {
    const mine = fingers.current.delete(e.pointerId);
    if (!click || !mine || moved.current || fingers.current.size > 0) return;
    const { spot } = spotAt(e);
    setOver(null);
    if (spot?.files === null) return onFile(spot.path);
    // Beside everything, or on the open folder itself: one step out.
    onFolder(spot === null || spot.path === at ? (of.get(at)?.above ?? "") : spot.path);
  };
  const key = (e: KeyboardEvent) => {
    const v = viewRef.current;
    if (e.key === "+" || e.key === "=") zoom(1.4);
    else if (e.key === "-") zoom(1 / 1.4);
    else if (e.key === "0") goTo(viewOf(""), true);
    else if (e.key.startsWith("Arrow") && v) setView({ ...v, x: v.x + (e.key === "ArrowRight" ? 60 : e.key === "ArrowLeft" ? -60 : 0) / v.k, y: v.y + (e.key === "ArrowDown" ? 60 : e.key === "ArrowUp" ? -60 : 0) / v.k });
    else return;
    e.preventDefault();
  };

  return (
    <div className="absolute inset-0">
      <canvas
        ref={setCanvas}
        role="img"
        tabIndex={0}
        aria-label="Map of the repo: folders are areas, files are dots, lines show which file uses which. Arrow keys move it, plus and minus zoom, 0 shows all. The same is in the list beside it."
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={(e) => up(e, true)}
        onPointerCancel={(e) => up(e, false)}
        onPointerLeave={() => setOver(null)}
        onKeyDown={key}
        className={`block size-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset ${over ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"}`}
      />
      {over && size && (
        <p className="pointer-events-none absolute z-10 max-w-[260px] rounded-md border border-line bg-float px-2.5 py-1.5 text-sm shadow-float [overflow-wrap:anywhere]" style={{ ...(over.x > size.w / 2 ? { right: size.w - over.x + 14 } : { left: over.x + 14 }), ...(over.y > size.h / 2 ? { bottom: size.h - over.y + 10 } : { top: over.y + 14 }) }}>
          <span className="font-medium">{over.spot.name}</span>
          <br />
          <span className="text-quiet">{over.spot.files === null ? over.spot.above || "At the top" : `${over.spot.files.toLocaleString("en-US")} ${over.spot.files === 1 ? "file" : "files"}`}</span>
        </p>
      )}
      <div role="group" aria-label="Size of the map" className="absolute right-2 bottom-2 flex rounded-md border border-line bg-card">
        <IconButton icon="minus" label="Smaller" onClick={() => zoom(1 / 1.5)} />
        <IconButton icon="plus" label="Bigger" onClick={() => zoom(1.5)} />
        <button type="button" className="min-h-8 rounded-md px-2.5 text-sm text-quiet hover:bg-hover hover:text-ink" onClick={() => (at === "" ? goTo(viewOf(""), true) : onFolder(""))}>
          Show all
        </button>
      </div>
    </div>
  );
}
