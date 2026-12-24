// The charts an artifact may use with `import { LineChart } from "charts"`. Drawn as SVG in the app's colours, so they
// are right in light and dark, in a picture and on paper.
import { type ComponentProps, type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { numberOf, shownNames, spread, ticks } from "./scale.ts";
import { format } from "./ui.tsx";

type Row = Record<string, any>;
type Key = string | { key: string; name?: string; color?: string };
interface Shared extends Omit<ComponentProps<"figure">, "title"> {
  data: readonly Row[];
  /** The name of what stands below. */
  x: string;
  /** One or more names of numbers. */
  y: Key | readonly Key[];
  height?: number;
  format?: (value: number) => string;
  /** Said to people who don't see it. */
  label?: string;
}

/** In this order, always: neighbours can be told apart by everybody, in light and in dark. */
export const COLORS = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
const MOST = COLORS.length;
const short = (v: number) => format(v, Math.abs(v) >= 10_000 ? "short" : {});

function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current!;
    const look = () => setWidth(el.clientWidth);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [box, width] as const;
}

const seriesOf = (y: Shared["y"]) => (Array.isArray(y) ? y : [y]).slice(0, MOST).map((k: Key, i) => (typeof k === "string" ? { key: k, name: k, color: COLORS[i]! } : { key: k.key, name: k.name ?? k.key, color: k.color ?? COLORS[i]! }));

const Legend = ({ of }: { of: { name: ReactNode; color: string; value?: string }[] }) => (
  <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-quiet">
    {of.map((s, i) => (
      <span key={i} className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: s.color }} />
        {s.name}
        {s.value && <span className="font-medium text-ink tabular-nums">{s.value}</span>}
      </span>
    ))}
  </figcaption>
);

function Tip({ left, width, title, lines }: { left: number; width: number; title: ReactNode; lines: { name: string; color: string; value: string }[] }) {
  return (
    <div className="pointer-events-none absolute top-1 z-10 max-w-[70%] min-w-28 rounded-md border border-line bg-float px-2.5 py-1.5 text-xs shadow-float" style={left > width / 2 ? { right: width - left + 12 } : { left: left + 12 }}>
      <p className="pb-1 font-medium [overflow-wrap:anywhere]">{title}</p>
      {lines.map((l) => (
        <p key={l.name} className="flex items-center gap-2 text-quiet">
          <span aria-hidden className="size-2 rounded-[2px]" style={{ background: l.color }} />
          <span className="min-w-0 flex-1 truncate">{l.name}</span>
          <span className="font-medium text-ink tabular-nums">{l.value}</span>
        </p>
      ))}
    </div>
  );
}

const Nothing = ({ height }: { height: number }) => (
  <div className="flex items-center justify-center border-y border-line text-quiet" style={{ height: Math.min(height, 120) }}>
    No values to draw
  </div>
);

/** Lines, areas and standing bars share the paper they are drawn on. */
function Plot({ how, data, x, y, height = 260, format: say = short, label, stacked = false, className = "", ...rest }: Shared & { how: "line" | "area" | "bar"; stacked?: boolean }) {
  const [box, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  const all = seriesOf(y);
  const values = all.map((s) => data.map((r) => numberOf(r[s.key])));
  const piled = stacked && all.length > 1;
  // Where each one begins and ends: on zero, or on those before it.
  const spans = all.map((_, s) =>
    data.map((_, i): [number, number] | null => {
      const v = values[s]![i]!;
      if (v === null) return null;
      if (!piled) return [0, v];
      const from = values.slice(0, s).reduce((sum, of) => sum + (of[i] !== null && of[i]! >= 0 === v >= 0 ? of[i]! : 0), 0);
      return [from, from + v];
    }),
  );
  let [low, high] = [how === "line" ? Infinity : 0, how === "line" ? -Infinity : 0];
  for (const one of spans) for (const p of one) if (p) [low, high] = [Math.min(low, p[1]), Math.max(high, p[1])];
  // A line may leave zero out when it would be flat otherwise.
  if (how === "line" && low > 0 && low < (high - low) * 2) low = 0;
  const empty = data.length === 0 || values.every((v) => v.every((n) => n === null));
  const marks = ticks(low, high, Math.max(2, Math.round(height / 55)));
  const [bottom, top] = [marks[0]!, marks.at(-1)!];
  const left = Math.max(...marks.map((m) => say(m).length)) * 7 + 12;
  // A few lines carry their names at their ends; then nobody has to look for a colour.
  const named = how === "line" && all.length > 1 && all.length < 6 && width > 460 && Math.max(...all.map((s) => s.name.length)) < 22;
  const right = named ? Math.max(...all.map((s) => s.name.length)) * 6.9 + 18 : 8;
  const [w, h] = [Math.max(10, width - left - right), height - 34];
  const yAt = (v: number) => 8 + h - 8 - ((v - bottom) / (top - bottom || 1)) * (h - 8);
  const slot = w / Math.max(1, data.length);
  const xAt = (i: number) => left + (how === "bar" ? slot * (i + 0.5) : data.length === 1 ? w / 2 : (i / (data.length - 1)) * w);
  const nameWidth = Math.min(110, Math.max(...data.slice(0, 400).map((r) => String(r[x] ?? "").length), 1) * 6.6 + 14);
  const written = shownNames(data.length, w / nameWidth);
  const zero = yAt(Math.min(Math.max(0, bottom), top));
  const pick = (e: PointerEvent) => {
    const px = e.clientX - box.current!.getBoundingClientRect().left - left;
    const i = how === "bar" ? Math.floor(px / slot) : Math.round((px / w) * (data.length - 1));
    setAt(Math.min(data.length - 1, Math.max(0, i || 0)));
  };
  const line = (s: number) => {
    let d = "";
    let pen = false;
    spans[s]!.forEach((p, i) => {
      if (p) d += `${pen ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(p[1]).toFixed(1)}`;
      pen = p !== null;
    });
    return d;
  };
  /** Closed below, one piece per stretch without a gap. */
  const area = (s: number) => {
    const parts: string[] = [];
    let run: number[] = [];
    const end = () => {
      if (run.length > 0) parts.push(`M${run.map((i) => `${xAt(i).toFixed(1)} ${yAt(spans[s]![i]![1]).toFixed(1)}`).join("L")}L${[...run].reverse().map((i) => `${xAt(i).toFixed(1)} ${yAt(Math.max(bottom, spans[s]![i]![0])).toFixed(1)}`).join("L")}Z`);
      run = [];
    };
    data.forEach((_, i) => (spans[s]![i] ? run.push(i) : end()));
    end();
    return parts.join("");
  };
  const ends = named ? spread(spans.map((s) => yAt(s.findLast((p) => p !== null)?.[1] ?? bottom)), 16, 12, h) : [];
  const lanes = piled ? 1 : all.length;
  const thick = Math.min(piled || all.length === 1 ? 36 : 24, Math.max(0.5, (slot * 0.72) / lanes));
  const bar = (s: number, i: number) => {
    const p = spans[s]![i];
    if (!p) return "";
    const from = xAt(i) - (thick * lanes) / 2 + (piled ? 0 : s * thick);
    const wide = Math.max(0.5, thick - (thick > 6 && lanes > 1 ? 2 : 0));
    const [a, b] = [yAt(p[0]), yAt(p[1])];
    const gap = piled && p[0] !== 0 && Math.abs(a - b) > 4 ? 2 : 0;
    const start = a - Math.sign(a - b) * gap;
    const size = Math.abs(start - b);
    const end = !piled || !spans.slice(s + 1).some((o) => o[i] && o[i]![1] >= 0 === p[1] >= 0 && o[i]![0] !== o[i]![1]);
    const r = end ? Math.min(2, wide / 2, size) : 0;
    const up = b <= start ? 1 : -1;
    return `M${from} ${start}V${b + up * r}Q${from} ${b} ${from + r} ${b}H${from + wide - r}Q${from + wide} ${b} ${from + wide} ${b + up * r}V${start}Z`;
  };
  const more = Array.isArray(y) ? y.length - MOST : 0;
  return (
    <figure className={`flex min-w-0 flex-col gap-2 ${className}`} {...rest}>
      {all.length > 1 && !named && <Legend of={all} />}
      <div ref={box} className="relative" style={empty ? undefined : { height }}>
        {empty ? (
          <Nothing height={height} />
        ) : (
          width > 0 && (
            <svg
              role="img"
              aria-label={label ?? `${all.map((s) => s.name).join(", ")} by ${x}, ${data.length} values from ${say(low)} to ${say(high)}`}
              tabIndex={0}
              width={width}
              height={height}
              className="block touch-pan-y"
              onPointerMove={pick}
              onPointerDown={pick}
              onPointerLeave={() => setAt(null)}
              onBlur={() => setAt(null)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (step === 0) return;
                e.preventDefault();
                setAt((n) => Math.min(data.length - 1, Math.max(0, (n ?? (step > 0 ? -1 : data.length)) + step)));
              }}
            >
              {marks.map((m) => (
                <g key={m}>
                  <line x1={left} x2={left + w} y1={yAt(m)} y2={yAt(m)} stroke="var(--color-line)" />
                  <text x={left - 8} y={yAt(m) + 4} textAnchor="end" fontSize="12" fill="var(--color-quiet)" className="tabular-nums">
                    {say(m)}
                  </text>
                </g>
              ))}
              {data.map((r, i) => {
                if (!written(i)) return null;
                const name = String(r[x] ?? "");
                const last = how !== "bar" && i === data.length - 1 && i > 0;
                return (
                  <text key={i} x={xAt(i)} y={height - 8} textAnchor={last ? "end" : i === 0 && how !== "bar" && data.length > 1 ? "start" : "middle"} fontSize="12" fill="var(--color-quiet)">
                    {name.length > 15 ? `${name.slice(0, 14)}…` : name}
                  </text>
                );
              })}
              {at !== null && (how === "bar" ? <rect x={left + slot * at} y={8} width={slot} height={h - 8} fill="var(--color-quiet)" opacity="0.1" /> : <line x1={xAt(at)} x2={xAt(at)} y1={8} y2={h} stroke="var(--color-edge)" />)}
              {all.map((s, n) =>
                how === "bar" ? (
                  <path key={s.key} d={data.map((_, i) => bar(n, i)).join("")} fill={s.color} />
                ) : (
                  <g key={s.key}>
                    {how === "area" && <path d={area(n)} fill={s.color} opacity={piled ? 0.75 : 0.16} />}
                    <path id={`${id}${n}`} d={line(n)} fill="none" stroke={piled && how === "area" ? "var(--color-card)" : s.color} strokeWidth="2" strokeLinejoin="round" />
                    {data.map((_, i) => {
                      const p = spans[n]![i];
                      // A value between two gaps would not be seen at all.
                      const alone = p && !spans[n]![i - 1] && !spans[n]![i + 1];
                      return p && (i === at || alone) ? <circle key={i} cx={xAt(i)} cy={yAt(p[1])} r="4.5" fill={s.color} stroke="var(--color-card)" strokeWidth="2" /> : null;
                    })}
                  </g>
                ),
              )}
              {ends.map((y, n) => (
                <text key={n} x={left + w + 10} y={y + 4} fontSize="13" fontWeight="500" fill={all[n]!.color}>
                  {all[n]!.name}
                </text>
              ))}
              {how !== "line" && <line x1={left} x2={left + w} y1={zero} y2={zero} stroke="var(--color-edge)" />}
              {how === "bar" && all.length === 1 && slot > 34 && data.map((_, i) => values[0]![i] !== null && <text key={i} x={xAt(i)} y={yAt(values[0]![i]!) + (values[0]![i]! < 0 ? 15 : -5)} textAnchor="middle" fontSize="12" fill="var(--color-ink)" className="tabular-nums">{say(values[0]![i]!)}</text>)}
            </svg>
          )
        )}
        {at !== null && data[at] && <Tip left={xAt(at)} width={width} title={String(data[at]![x] ?? "")} lines={all.map((s, n) => ({ name: s.name, color: s.color, value: values[n]![at] === null ? "–" : say(values[n]![at]!) }))} />}
      </div>
      {more > 0 && <p className="text-sm text-quiet">{more} more {more === 1 ? "is" : "are"} not drawn: {MOST} is the most that can be told apart.</p>}
    </figure>
  );
}

export const LineChart = (props: Shared) => <Plot how="line" {...props} />;
export const AreaChart = (props: Shared & { stacked?: boolean }) => <Plot how="area" {...props} />;

/** `horizontal` = lying bars, for long names. */
export function BarChart({ horizontal = false, ...props }: Shared & { stacked?: boolean; horizontal?: boolean }) {
  return horizontal ? <Lying {...props} /> : <Plot how="bar" {...props} />;
}

function Lying({ data, x, y, height, format: say = short, label, stacked = false, className = "", ...rest }: Shared & { stacked?: boolean }) {
  const all = seriesOf(y);
  const [most, setMost] = useState(60);
  const [at, setAt] = useState<number | null>(null);
  const names = `min(38%, ${Math.max(...data.map((r) => String(r[x] ?? "").length), 4) + 1}ch)`;
  const sums = data.map((r) => all.map((s) => Math.max(0, numberOf(r[s.key]) ?? 0)));
  const high = sums.reduce((most, r) => Math.max(most, stacked ? r.reduce((a, b) => a + b, 0) : Math.max(...r)), 0) || 1;
  if (data.length === 0) return <Nothing height={height ?? 160} />;
  return (
    <figure aria-label={label} className={`flex min-w-0 flex-col gap-2.5 ${className}`} {...rest}>
      {all.length > 1 && <Legend of={all} />}
      <div className={`flex flex-col gap-2 ${height === undefined ? "" : "overflow-y-auto"}`} style={height === undefined ? undefined : { maxHeight: height }}>
        {data.slice(0, most).map((r, i) => (
          <div key={i} className="relative grid items-center gap-3 text-sm" style={{ gridTemplateColumns: `${names} minmax(0, 1fr)` }} onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(null)}>
            <span className="line-clamp-2 leading-tight [overflow-wrap:break-word]" title={String(r[x] ?? "")}>
              {String(r[x] ?? "")}
            </span>
            <span className={stacked ? "flex h-5 items-center gap-px" : "flex flex-col gap-[2px]"}>
              {all.map((s, n) => (
                <span key={s.key} className="flex min-w-0 items-center gap-2" style={stacked ? { width: `${(sums[i]![n]! / high) * 82}%` } : undefined}>
                  <span className="h-3.5 shrink-0 rounded-r-[2px]" style={{ background: s.color, width: stacked ? "100%" : `${(sums[i]![n]! / high) * 82}%`, minWidth: sums[i]![n]! > 0 ? 2 : 0 }} />
                  {!stacked && <span className="font-medium tabular-nums">{numberOf(r[s.key]) === null ? "–" : say(numberOf(r[s.key])!)}</span>}
                </span>
              ))}
              {stacked && <span className="pl-1.5 font-medium tabular-nums">{say(sums[i]!.reduce((a, b) => a + b, 0))}</span>}
            </span>
            {stacked && at === i && all.length > 1 && (
              <span className="pointer-events-none absolute top-full right-0 z-10 flex flex-wrap gap-x-4 rounded-md border border-line bg-float px-2.5 py-1.5 text-xs shadow-float">
                {all.map((s, n) => (
                  <span key={s.key} className="text-quiet">
                    {s.name} <span className="font-medium text-ink tabular-nums">{say(sums[i]![n]!)}</span>
                  </span>
                ))}
              </span>
            )}
          </div>
        ))}
        {data.length > most && (
          <button type="button" onClick={() => setMost(most + 200)} className="self-start">
            Show {Math.min(200, data.length - most)} more of {format(data.length - most)}
          </button>
        )}
      </div>
    </figure>
  );
}

/** Parts of a whole. More than 7 parts: the small ones together are "Other". */
export function PieChart({ data, name, value, height = 220, format: say = short, label, className = "", ...rest }: Omit<Shared, "x" | "y"> & { name: string; value: string }) {
  const [at, setAt] = useState<number | null>(null);
  const known = data.map((r) => ({ name: String(r[name] ?? ""), value: Math.max(0, numberOf(r[value]) ?? 0) })).filter((p) => p.value > 0);
  const sorted = [...known].sort((a, b) => b.value - a.value);
  const parts = sorted.length > MOST ? [...sorted.slice(0, MOST - 1), { name: "Other", value: sorted.slice(MOST - 1).reduce((s, p) => s + p.value, 0) }] : known;
  const sum = parts.reduce((s, p) => s + p.value, 0);
  if (sum === 0) return <Nothing height={height} />;
  let turn = 0;
  const point = (t: number, r: number) => `${50 + r * Math.sin(t * 2 * Math.PI)} ${50 - r * Math.cos(t * 2 * Math.PI)}`;
  const shapes = parts.map((p) => {
    const [from, to] = [turn, (turn += p.value / sum)];
    // A whole circle has no beginning and no end, so it is drawn as two halves.
    if (to - from > 0.9999) return `M${point(0, 48)}A48 48 0 0 1 ${point(0.5, 48)}A48 48 0 0 1 ${point(0, 48)}ZM${point(0, 30)}A30 30 0 0 0 ${point(0.5, 30)}A30 30 0 0 0 ${point(0, 30)}Z`;
    const big = to - from > 0.5 ? 1 : 0;
    return `M${point(from, 48)}A48 48 0 ${big} 1 ${point(to, 48)}L${point(to, 30)}A30 30 0 ${big} 0 ${point(from, 30)}Z`;
  });
  const percent = (v: number) => format((v / sum) * 100, "percent");
  return (
    <figure className={`flex flex-wrap items-center gap-5 ${className}`} {...rest}>
      <div className="relative shrink-0" style={{ width: height, height, maxWidth: "100%" }}>
        <svg role="img" aria-label={label ?? parts.map((p) => `${p.name} ${percent(p.value)}`).join(", ")} viewBox="0 0 100 100" className="size-full" onPointerLeave={() => setAt(null)}>
          {shapes.map((d, i) => (
            <path key={i} d={d} fill={COLORS[i]} stroke="var(--color-card)" strokeWidth="1" opacity={at === null || at === i ? 1 : 0.4} onPointerEnter={() => setAt(i)} />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-[24%] flex flex-col items-center justify-center text-center">
          <span className="text-xl font-semibold tabular-nums">{say(at === null ? sum : parts[at]!.value)}</span>
          <span className="line-clamp-2 text-xs text-quiet">{at === null ? "in all" : parts[at]!.name}</span>
        </div>
      </div>
      <figcaption className="flex min-w-40 flex-1 flex-col gap-1 text-sm">
        {parts.map((p, i) => (
          <span key={i} onPointerEnter={() => setAt(i)} onPointerLeave={() => setAt(null)} className="flex items-center gap-2 py-0.5">
            <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: COLORS[i] }} />
            <span className="min-w-0 flex-1 truncate text-quiet">{p.name}</span>
            <span className="font-medium tabular-nums">{say(p.value)}</span>
            <span className="w-12 text-right text-quiet tabular-nums">{percent(p.value)}</span>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
