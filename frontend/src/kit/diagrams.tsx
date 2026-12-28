// The drawings an artifact may use with `import { Architecture, Diagram } from "diagrams"`. Agents read about them in
// backend/src/artifacts/tool.ts: change both together.
import { type ComponentProps, type ComponentType, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SMALLEST, turned } from "../logic/artifacts.ts";
import { Box, Cloud, Cpu, Database, Globe, HardDrive, Layers, Monitor, Shield, Users, Zap } from "./icons.tsx";
import { type Box as Place, type Line, linesOf, pathOf } from "./lines.ts";

type Rest = Omit<ComponentProps<"figure">, "title">;
const cx = (...all: (string | false | null | undefined)[]) => all.filter(Boolean).join(" ");

/** What a part can be. The colours are the same as in backend/src/artifacts/frame/diagram.js. */
const KINDS: Record<string, { word: string; color: number; icon: ComponentType<{ size?: number; className?: string }> }> = {
  person: { word: "People", color: 1, icon: Users },
  app: { word: "App", color: 1, icon: Monitor },
  gateway: { word: "Gateway", color: 6, icon: Shield },
  service: { word: "Service", color: 5, icon: Box },
  worker: { word: "Worker", color: 2, icon: Cpu },
  queue: { word: "Queue", color: 4, icon: Layers },
  database: { word: "Database", color: 3, icon: Database },
  storage: { word: "Storage", color: 3, icon: HardDrive },
  cache: { word: "Cache", color: 7, icon: Zap },
  outside: { word: "Outside service", color: 8, icon: Globe },
};
/** Names agents may use instead. */
const ALSO: Record<string, string> = { user: "person", users: "person", actor: "person", client: "app", web: "app", frontend: "app", mobile: "app", api: "service", backend: "service", server: "service", proxy: "gateway", loadbalancer: "gateway", auth: "gateway", job: "worker", cron: "worker", event: "queue", topic: "queue", stream: "queue", db: "database", bucket: "storage", files: "storage", external: "outside", thirdparty: "outside" };
const OTHER = { word: "Part", color: 8, icon: Cloud };
const kindOf = (kind = "") => {
  const k = kind.toLowerCase().replace(/[^a-z]/g, "");
  return KINDS[ALSO[k] ?? k] ?? OTHER;
};

export interface Part {
  /** What links call it. Left out = its name. */
  id?: string;
  name: string;
  kind?: string;
  /** What it is made with, in a few words. */
  tech?: ReactNode;
  about?: ReactNode;
}
export interface Link {
  from: string;
  to: string;
  /** What goes there. */
  label?: ReactNode;
  /** Nobody waits for the answer. */
  later?: boolean;
}

const same = (a: readonly Line[], b: readonly Line[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * How a system is put together: its parts in layers, from who uses it down to where the data is, with numbered lines that
 * are told below. A part or a line that is pointed at shows what belongs to it.
 */
export function Architecture({ layers, links = [], className, ...rest }: Rest & { layers: readonly { name: ReactNode; parts: readonly Part[] }[]; links?: readonly Link[] }) {
  const area = useRef<HTMLDivElement>(null);
  const [{ lines, width, height }, setDrawn] = useState<{ lines: Line[]; width: number; height: number }>({ lines: [], width: 0, height: 0 });
  const [picked, setPicked] = useState<string | number | null>(null);
  const [over, setOver] = useState<string | number | null>(null);
  const idOf = (p: Part) => p.id ?? p.name;
  const parts = useMemo(() => new Map(layers.flatMap((l, at) => l.parts.map((p) => [idOf(p), { ...p, at }] as const))), [layers]);
  const known = useMemo(() => {
    const byName = new Map([...parts].map(([id, p]) => [p.name, id]));
    const find = (name: string) => (parts.has(name) ? name : (byName.get(name) ?? name));
    return links.map((l) => ({ ...l, from: find(l.from), to: find(l.to) }));
  }, [parts, links]);
  const far = known.filter((l) => Math.abs((parts.get(l.from)?.at ?? 0) - (parts.get(l.to)?.at ?? 0)) > 1).length;
  /** Free on the right, for lines that pass a layer. */
  const strip = 24 + Math.min(far, 7) * 13;
  const gap = Math.min(46 + known.length * 2.5, 86);

  useLayoutEffect(() => {
    const el = area.current!;
    const look = () => {
      const all = el.getBoundingClientRect();
      const boxes = [...el.querySelectorAll<HTMLElement>("[data-part]")].map((b): Place => {
        const r = b.getBoundingClientRect();
        return { id: b.dataset.part!, x: r.left - all.left, y: r.top - all.top, w: r.width, h: r.height };
      });
      const next = linesOf(boxes, known, all.width, all.width - strip);
      setDrawn((was) => (was.width === all.width && was.height === all.height && same(was.lines, next) ? was : { lines: next, width: all.width, height: all.height }));
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    // The letters may come later, and are wider or narrower then.
    void document.fonts.ready.then(look);
    return () => watch.disconnect();
  }, [known, strip, layers]);

  const now = over ?? picked;
  const lit = (n: number) => now === null || now === n || known[n]!.from === now || known[n]!.to === now;
  const litPart = (id: string) => now === null || now === id || known.some((l, n) => (now === n || (typeof now === "string" && (l.from === now || l.to === now))) && (l.from === id || l.to === id));
  const pick = (what: string | number) => setPicked(picked === what ? null : what);
  const chosen = typeof picked === "string" ? parts.get(picked) : undefined;
  const name = (id: string) => parts.get(id)?.name ?? id;
  return (
    <figure className={cx("@container min-w-0", className)} {...rest}>
      <div ref={area} className="relative flex flex-col" style={{ gap, paddingRight: strip, paddingBottom: known.some((l) => parts.get(l.from)?.at === layers.length - 1 && parts.get(l.to)?.at === layers.length - 1) ? 36 : 0 }}>
        {layers.map((l, i) => (
          <div key={i} className="grid grid-cols-1 items-center gap-x-4 gap-y-2 rounded-lg bg-raised/70 p-3 @2xl:grid-cols-[104px_minmax(0,1fr)]">
            <span className="text-sm font-medium text-quiet">{l.name}</span>
            <div className="flex min-w-0 flex-wrap justify-center gap-x-12" style={{ rowGap: gap }}>
              {l.parts.map((p) => {
                const id = idOf(p);
                const kind = kindOf(p.kind);
                const color = `var(--series-${kind.color})`;
                return (
                  <button key={id} type="button" data-part={id} aria-pressed={picked === id} onClick={() => pick(id)} onPointerEnter={() => setOver(id)} onPointerLeave={() => setOver(null)} className={cx("relative z-[2] flex min-w-36 max-w-60 flex-[1_1_150px] items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-opacity", !litPart(id) && "opacity-35")} style={{ background: `color-mix(in oklab, ${color} 13%, var(--page))`, borderColor: `color-mix(in oklab, ${color} ${picked === id ? 100 : 55}%, var(--page))` }}>
                    <span className="mt-[2px]" style={{ color: `color-mix(in oklab, ${color} 75%, var(--ink))` }}>
                      <kind.icon size={17} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-base leading-snug font-medium [overflow-wrap:anywhere]">{p.name}</span>
                      <span className="block text-xs text-quiet">{p.tech ?? kind.word}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <svg aria-hidden width={width} height={height} className="pointer-events-none absolute top-0 left-0 z-[1] max-w-none!">
          {lines.map((l) => {
            const strong = now !== null && lit(l.n);
            const [a, b] = l.points.slice(-2) as [[number, number], [number, number]];
            const turn = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
            const color = strong ? "var(--accent)" : "var(--quiet)";
            return (
              <g key={l.n} opacity={lit(l.n) ? 1 : 0.15}>
                <path d={pathOf(l.points)} fill="none" stroke={color} strokeWidth={strong ? 2 : 1.3} strokeDasharray={known[l.n]!.later ? "5 4" : undefined} />
                <path d="M-8 -4.5L0 0L-8 4.5z" fill={color} transform={`translate(${b[0]} ${b[1]}) rotate(${turn})`} />
                {known[l.n]!.label !== undefined && (
                  <g transform={`translate(${l.mark[0]} ${l.mark[1]})`}>
                    <circle r={9} fill={strong ? "var(--accent)" : "var(--page)"} stroke={color} />
                    <text textAnchor="middle" dy="0.35em" fontSize={11} fontWeight={600} fill={strong ? "var(--page)" : "var(--ink)"}>
                      {l.n + 1}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      {chosen && chosen.about !== undefined && (
        <p role="status" className="mt-3 text-base">
          <span className="font-medium">{chosen.name}</span>: {chosen.about}
        </p>
      )}
      {known.some((l) => l.label !== undefined) && (
        <ol className="m-0 mt-4 grid list-none grid-cols-1 gap-x-8 p-0 @2xl:grid-cols-2">
          {known.map((l, n) =>
            l.label === undefined ? null : (
              <li key={n} className="m-0">
                <button type="button" aria-pressed={picked === n} onClick={() => pick(n)} onPointerEnter={() => setOver(n)} onPointerLeave={() => setOver(null)} className={cx("flex w-full items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left hover:bg-hover", picked === n && "bg-hover")}>
                  <span className="mt-[1px] flex size-[19px] shrink-0 items-center justify-center rounded-full border border-quiet text-xs font-medium tabular-nums">{n + 1}</span>
                  <span className="min-w-0 text-base">
                    {l.label}
                    <span className="block text-sm text-quiet">
                      {name(l.from)} to {name(l.to)}
                      {l.later && ", in the background"}
                    </span>
                  </span>
                </button>
              </li>
            ),
          )}
        </ol>
      )}
    </figure>
  );
}

// ---------- everything else that is drawn from words ----------

interface Mermaid {
  initialize(settings: object): void;
  render(id: string, text: string): Promise<{ svg: string }>;
}
type Page = { mermaid?: Mermaid; diagramLook(text: string, look: { dark: boolean; colors: Record<string, unknown>; font: string }): { settings: object; text: string; middle(svg: Element): Element } };

/** Mermaid counts with colours, so it needs them as #rrggbb and not by name. */
function colours() {
  const probe = document.body.appendChild(document.createElement("i"));
  const read = (name: string) => {
    probe.style.color = `var(--${name})`;
    return `#${(getComputedStyle(probe).color.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => Math.round(Number(v)).toString(16).padStart(2, "0")).join("")}`;
  };
  try {
    return { ...Object.fromEntries(["page", "card", "ink", "quiet", "line", "accent", "raised", "edge"].map((n) => [n, read(n)])), series: Array.from({ length: 8 }, (_, i) => read(`series-${i + 1}`)) };
  } finally {
    probe.remove();
  }
}

let n = 0;
/** One after the other: all of them share one look. */
let line: Promise<unknown> = Promise.resolve();
function draw(text: string): Promise<{ svg: string; width: number }> {
  const next = line.then(async () => {
    const page = window as unknown as Page;
    if (!page.mermaid) throw new Error("The part that draws diagrams is not here. Write <Diagram text={…} /> with an import from “diagrams”.");
    const font = '"Geist Variable", system-ui, sans-serif';
    await document.fonts.load(`14px ${font}`).catch(() => {});
    const { settings, text: whole, middle } = page.diagramLook(text, { dark: document.documentElement.dataset.theme === "dark", colors: colours(), font });
    page.mermaid.initialize(settings);
    const { svg } = await page.mermaid.render(`diagram${(n += 1)}`, whole);
    const width = Number(/viewBox="[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)/.exec(svg)?.[1] ?? 600);
    const holder = document.createElement("div");
    holder.innerHTML = svg;
    middle(holder);
    return { svg: holder.innerHTML, width: Math.ceil(width) };
  });
  line = next.catch(() => {});
  return next;
}
/** Its lines may stand in from the edge, as they do in code. */
function flush(text: string): string {
  const lines = text.replace(/^\s*\n|\s+$/g, "").split("\n");
  const least = Math.min(...lines.filter((l) => l.trim() !== "").map((l) => /^\s*/.exec(l)![0].length));
  return lines.map((l) => l.slice(least)).join("\n");
}

/** A drawing from Mermaid text, in the colours of the page. */
export function Diagram({ text, caption, className, ...rest }: Rest & { text: string; caption?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<{ svg: string; width: number } | { why: string } | null>(null);
  const [room, setRoom] = useState(0);
  const [theme, setTheme] = useState(0);
  const words = useMemo(() => flush(text), [text]);
  useLayoutEffect(() => {
    const el = box.current!;
    const look = () => setRoom(Math.round(el.clientWidth));
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    const change = () => setTheme((t) => t + 1);
    window.addEventListener("themechange", change);
    return () => (watch.disconnect(), window.removeEventListener("themechange", change));
  }, []);
  useEffect(() => {
    if (room === 0) return;
    let gone = false;
    (async () => {
      const asGiven = await draw(words);
      // A flow too wide to read here runs down instead.
      const other = asGiven.width * SMALLEST > room ? turned(words) : null;
      const down = other === null ? null : await draw(other);
      return down && down.width < asGiven.width ? down : asGiven;
    })().then(
      (d) => gone || setDrawn(d),
      (err: unknown) => {
        if (gone) return;
        const why = err instanceof Error ? err.message : String(err);
        setDrawn({ why });
        // Told to the app as well, which offers to have it put right.
        setTimeout(() => {
          throw new Error(`A diagram can't be drawn: ${why}`);
        });
      },
    );
    return () => {
      gone = true;
    };
  }, [words, theme, room]);
  return (
    <figure className={cx("min-w-0", className)} {...rest}>
      <div ref={box} className="sideways overflow-x-auto">
        {drawn === null ? (
          <p className="py-6 text-center text-sm text-quiet">Drawing…</p>
        ) : "why" in drawn ? (
          <>
            <p role="alert" className="mb-2 text-sm text-bad">
              This diagram has a mistake in it, so it can’t be drawn. This is its text:
            </p>
            <pre>{words}</pre>
          </>
        ) : (
          <div role="img" aria-label={typeof caption === "string" ? caption : "Diagram"} className="mx-auto [&>svg]:block [&>svg]:h-auto [&>svg]:w-full [&>svg]:max-w-none!" style={{ width: drawn.width, maxWidth: "100%", minWidth: Math.ceil(drawn.width * SMALLEST) }} dangerouslySetInnerHTML={{ __html: drawn.svg }} />
        )}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
