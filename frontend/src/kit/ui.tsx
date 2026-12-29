// The ready-made parts an artifact may use with `import { Card } from "ui"`. They are in the app's colours, light and
// dark, and work on a phone. Agents read about them in backend/src/artifacts/tool.ts: change both together.
import { type ComponentProps, type ComponentType, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { readCsv, numberIn, type Sort, tableRows } from "../logic/artifacts.ts";
import { areAmounts, withBreaks } from "../logic/cells.ts";
import { AlertTriangle, ArrowDown, ArrowRight, ArrowUp, CheckCircle, Search } from "./icons.tsx";

type State = "good" | "ask" | "bad" | "accent" | "quiet";
/** The eight colours of the charts, by name: for what kind of thing it is. The states are for how it goes. */
const NAMES = ["blue", "orange", "green", "yellow", "purple", "teal", "pink", "grey"] as const;
export type Color = (typeof NAMES)[number];
type Tone = State | Color;
type Rest = Omit<ComponentProps<"div">, "title">;
const cx = (...all: (string | false | null | undefined)[]) => all.filter(Boolean).join(" ");
/** Names agents may use from other sets of parts. */
const TONES: Record<string, Tone> = { good: "good", success: "good", ask: "ask", warning: "ask", bad: "bad", danger: "bad", error: "bad", destructive: "bad", red: "bad", accent: "accent", info: "accent", gray: "grey", ...Object.fromEntries(NAMES.map((n) => [n, n])) };
const toneOf = (t: string | undefined): Tone => TONES[t ?? ""] ?? "quiet";
const INK: Record<Tone, string> = { good: "text-good", ask: "text-ask", bad: "text-bad", accent: "text-accent", quiet: "text-quiet", blue: "text-blue-ink", orange: "text-orange-ink", green: "text-green-ink", yellow: "text-yellow-ink", purple: "text-purple-ink", teal: "text-teal-ink", pink: "text-pink-ink", grey: "text-grey-ink" };
const FILL: Record<Tone, string> = { good: "bg-good", ask: "bg-ask", bad: "bg-bad", accent: "bg-main", quiet: "bg-quiet", blue: "bg-blue", orange: "bg-orange", green: "bg-green", yellow: "bg-yellow", purple: "bg-purple", teal: "bg-teal", pink: "bg-pink", grey: "bg-grey" };
/** Behind text. */
const SOFT: Record<Tone, string> = { good: "bg-good/12", ask: "bg-ask/14", bad: "bg-bad/12", accent: "bg-accent/12", quiet: "bg-raised", blue: "bg-blue-soft", orange: "bg-orange-soft", green: "bg-green-soft", yellow: "bg-yellow-soft", purple: "bg-purple-soft", teal: "bg-teal-soft", pink: "bg-pink-soft", grey: "bg-grey-soft" };

type How = "short" | "percent" | Intl.NumberFormatOptions | ((value: number) => string);
/** 1234.5 → "1,234.5"; short → "1.2K". */
export function format(value: unknown, how: How = {}): string {
  if (typeof value !== "number") return value === null || value === undefined ? "" : String(value);
  if (!Number.isFinite(value)) return "–";
  if (typeof how === "function") return how(value);
  if (how === "percent") return `${value.toLocaleString("en", { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString("en", how === "short" ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2, ...how });
}

/** `color` = the top of the page stands on a soft field of it. */
export function Page({ title, about, actions, color, children, className, ...rest }: Rest & { color?: string; title?: ReactNode; about?: ReactNode; actions?: ReactNode }) {
  return (
    <main data-page className={cx("mx-auto w-full max-w-[1000px] px-4 pt-7 pb-14 sm:px-8 sm:pt-9", className)} {...rest}>
      {(title || actions) && (
        <header className={cx("flex flex-wrap items-end gap-x-6 gap-y-3", color ? cx("mb-7 rounded-lg px-5 py-5 sm:px-6", SOFT[toneOf(color)]) : "pb-7")}>
          <div className="min-w-0 flex-[1_1_320px]">
            {title && <h1>{title}</h1>}
            {about && <p className={cx("mt-1.5 max-w-[72ch] text-pretty", color ? INK[toneOf(color)] : "text-quiet")}>{about}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="page min-w-0">{children}</div>
    </main>
  );
}

/** As many beside each other as fit, each at least `min` wide. */
export function Grid({ min = 200, children, className, style, ...rest }: Rest & { min?: number }) {
  return (
    <div className={cx("grid gap-x-8 gap-y-6", className)} style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))`, ...style }} {...rest}>
      {children}
    </div>
  );
}

/** A part of a page with a name: a line above it and air, no box. One inside another has no line. */
export function Section({ title, about, action, children, className, ...rest }: Rest & { title?: ReactNode; about?: ReactNode; action?: ReactNode }) {
  return (
    <section className={cx("part min-w-0", className)} {...rest}>
      {(title || action) && (
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2 pb-3">
          <div className="min-w-0 flex-1">
            {title && <h2>{title}</h2>}
            {about && <p className="mt-0.5 max-w-[72ch] text-sm text-pretty text-quiet">{about}</p>}
          </div>
          {action}
        </div>
      )}
      <div className="flow min-w-0">{children}</div>
    </section>
  );
}
/** With a colour: a soft field for one thing among several. Without: as a Section, which is what it was called before. */
export function Card({ color, icon: Icon, title, about, action, children, className, ...rest }: Rest & { color?: string; icon?: Drawn; title?: ReactNode; about?: ReactNode; action?: ReactNode }) {
  if (!color) return <Section {...{ title, about, action, className }} {...rest}>{children}</Section>;
  const tone = toneOf(color);
  return (
    <div className={cx("min-w-0 rounded-lg px-4 py-3.5", SOFT[tone], className)} {...rest}>
      {(title || action) && (
        <div className="flex items-start gap-2.5">
          {Icon && <Icon size={17} className={cx("mt-[2px]", INK[tone])} />}
          <div className="min-w-0 flex-1">
            {title && <h3 className={INK[tone]}>{title}</h3>}
            {about && <p className="text-sm text-quiet">{about}</p>}
          </div>
          {action}
        </div>
      )}
      {children && <div className={cx("flow min-w-0", title || action ? "mt-1.5" : "")}>{children}</div>}
    </div>
  );
}

/** A process from its first step to its last. What leads away from it stands beside the step where it does. */
export interface Step {
  title: ReactNode;
  /** Who or what does it. */
  who?: ReactNode;
  text?: ReactNode;
  color?: string;
  exits?: { when: ReactNode; then: ReactNode; tone?: string }[];
}
export function Steps({ steps, color = "accent", className, ...rest }: Rest & { steps: readonly Step[]; color?: string }) {
  const beside = steps.some((s) => s.exits?.length);
  return (
    <ol className={cx("m-0 list-none p-0", className)} {...(rest as object)}>
      {steps.map((s, i) => (
        <li key={i} className={cx("grid grid-cols-[26px_minmax(0,1fr)] gap-x-4", beside && "min-[720px]:grid-cols-[26px_minmax(0,1fr)_minmax(0,0.85fr)]")}>
          <div aria-hidden className="row-span-2 flex flex-col items-center min-[720px]:row-span-1">
            <span className={cx("flex size-[26px] shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums", SOFT[toneOf(s.color ?? color)], INK[toneOf(s.color ?? color)])}>{i + 1}</span>
            {i < steps.length - 1 && <span className="w-px flex-1 bg-edge" />}
          </div>
          <div className={cx("min-w-0 pt-0.5", i < steps.length - 1 ? "pb-6" : "", beside && s.exits !== undefined && s.exits.length > 0 && "max-[719px]:pb-2")}>
            <h3>{s.title}</h3>
            {s.who && <p className="text-sm text-quiet">{s.who}</p>}
            {s.text && <div className="mt-1 max-w-[60ch] text-pretty">{s.text}</div>}
          </div>
          {s.exits && s.exits.length > 0 && (
            <ul className="col-start-2 m-0 flex list-none flex-col gap-2 p-0 pb-6 text-base min-[720px]:col-start-3 min-[720px]:pt-1">
              {s.exits.map((e, n) => (
                <li key={n} className="flex gap-2.5">
                  <ArrowRight size={14} className={cx("mt-[4px]", INK[toneOf(e.tone)])} />
                  <span className="min-w-0">
                    <span className="text-quiet">{e.when}: </span>
                    {e.then}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

type Drawn = ComponentType<{ size?: number; className?: string }>;
/** One number. `change` is written as it is given; `good` says whether it is a good one. */
export function Stat({ label, value, unit, change, good, about, color, icon: _, className, ...rest }: Rest & { color?: string; label: ReactNode; value: ReactNode; unit?: ReactNode; change?: ReactNode; good?: boolean | null; about?: ReactNode; /** Not drawn any more: it says nothing the label doesn't. */ icon?: Drawn }) {
  const up = typeof change === "number" ? change >= 0 : !/^\s*[-−–]/.test(String(change ?? ""));
  return (
    <div className={cx("flex min-w-0 flex-col", color && cx("rounded-lg px-4 py-3", SOFT[toneOf(color)]), className)} {...rest}>
      <span className={cx("text-sm", color ? INK[toneOf(color)] : "text-quiet")}>{label}</span>
      <span className="text-[22px] leading-[1.3] font-semibold tracking-[-0.015em] tabular-nums">
        {typeof value === "number" ? format(value) : value}
        {unit && <span className="ml-1 text-base font-normal tracking-normal text-quiet">{unit}</span>}
      </span>
      {(change !== undefined && change !== null) || about ? (
        <span className="flex flex-wrap items-center gap-x-1.5 text-sm text-quiet">
          {change !== undefined && change !== null && (
            <span className={cx("inline-flex items-center gap-0.5 font-medium", good === undefined || good === null ? "text-ink" : good ? "text-good" : "text-bad")}>
              {up ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
              {typeof change === "number" ? format(Math.abs(change)) : typeof change === "string" ? change.replace(/^\s*[-−–+]\s*/, "") : change}
            </span>
          )}
          {about}
        </span>
      ) : null}
    </div>
  );
}

/** Its look stands in backend/src/artifacts/frame/plain.css, with that of a plain button. */
export const Button = ({ look = "plain", type = "button", ...rest }: ComponentProps<"button"> & { look?: "main" | "plain" | "quiet" }) => <button type={type} data-look={look} {...rest} />;

/** A state in a word, in its colour. */
export const Badge = ({ tone, icon: Icon, children, className, ...rest }: Rest & { tone?: string; icon?: Drawn }) => (
  <span className={cx("inline-flex items-center gap-1 rounded-sm px-1.5 py-px text-sm font-medium whitespace-nowrap", SOFT[toneOf(tone)], INK[toneOf(tone)], className)} {...rest}>
    {Icon && <Icon size={13} />}
    {children}
  </span>
);

export function Note({ tone = "accent", title, children, className, ...rest }: Rest & { tone?: string; title?: ReactNode }) {
  const kind = toneOf(tone);
  const Icon = kind === "bad" || kind === "ask" ? AlertTriangle : kind === "good" ? CheckCircle : null;
  return (
    <div className={cx("flex max-w-[80ch] gap-2.5 rounded-lg px-4 py-3", SOFT[kind], className)} {...rest}>
      {Icon && <Icon size={16} className={cx("mt-[3px]", INK[kind])} />}
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <div className="flow">{children}</div>
      </div>
    </div>
  );
}

export function Progress({ value, max = 100, tone = "accent", label, className, ...rest }: Rest & { value: number; max?: number; tone?: string; label?: ReactNode }) {
  const part = max > 0 && Number.isFinite(value) ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className={cx("flex flex-col gap-1.5", className)} {...rest}>
      {label && (
        <span className="flex justify-between gap-3 text-base">
          <span className="min-w-0">{label}</span>
          <span className="shrink-0 text-quiet tabular-nums">{format(value)}{max === 100 ? "%" : ` of ${format(max)}`}</span>
        </span>
      )}
      <span role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} className="block h-1.5 overflow-hidden rounded-full bg-hover">
        <span className={cx("block h-full rounded-full", FILL[toneOf(tone)])} style={{ width: `${part * 100}%` }} />
      </span>
    </div>
  );
}

/** A few choices beside each other, one of them picked. */
type Choices<T extends string> = readonly (T | { value: T; label: ReactNode })[];
const both = <T extends string>(o: T | { value: T; label: ReactNode }) => (typeof o === "object" ? o : { value: o, label: o as ReactNode });
export function Choice<T extends string>({ options, value, onChange, label, className, ...rest }: Omit<Rest, "onChange"> & { options: Choices<T>; value: T; onChange: (value: T) => void; label?: string }) {
  return (
    <div role="group" aria-label={label} className={cx("inline-flex max-w-full self-start overflow-x-auto rounded-md border border-edge", className)} {...rest}>
      {options.map(both).map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} className={cx("min-h-8 rounded-none border-l border-edge px-3 text-sm whitespace-nowrap first:rounded-l-[5px] first:border-l-0 last:rounded-r-[5px] focus-visible:-outline-offset-2", o.value === value ? "bg-picked text-ink" : "text-quiet hover:bg-hover hover:text-ink")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** `tabs` = names with what they show. */
export function Tabs({ tabs, first, className, ...rest }: Rest & { tabs: Record<string, ReactNode> | { name: string; content: ReactNode }[]; first?: string }) {
  const all = Array.isArray(tabs) ? tabs : Object.entries(tabs).map(([name, content]) => ({ name, content }));
  const [picked, setPicked] = useState(first ?? all[0]?.name ?? "");
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const at = Math.max(0, all.findIndex((t) => t.name === picked));
  const go = (to: number) => {
    const n = (to + all.length) % all.length;
    setPicked(all[n]!.name);
    (row.current?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className={cx("flex min-w-0 flex-col gap-4", className)} {...rest}>
      <div ref={row} role="tablist" className="flex gap-5 overflow-x-auto border-b border-line">
        {all.map((t, i) => (
          <button key={t.name} type="button" role="tab" id={`${id}-${i}`} aria-selected={i === at} aria-controls={`${id}-panel`} tabIndex={i === at ? 0 : -1} onClick={() => setPicked(t.name)} onKeyDown={(e) => { if (e.key === "ArrowRight") go(i + 1); else if (e.key === "ArrowLeft") go(i - 1); }} className={cx("min-h-10 rounded-none border-b-2 text-base whitespace-nowrap focus-visible:-outline-offset-2", i === at ? "border-accent font-medium text-ink" : "border-transparent text-quiet hover:text-ink")}>
            {t.name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${at}`} className="flow min-w-0">
        {all[at]?.content}
      </div>
    </div>
  );
}

/** The look of a field stands in backend/src/artifacts/frame/plain.css, with that of a plain one. */
const Labelled = ({ label, children, className }: { label?: ReactNode; children: ReactNode; className?: string | undefined }) => (label ? <label className={cx("flex min-w-0 flex-col gap-1 text-sm text-quiet *:text-ink", className)}>{typeof label === "string" ? <span className="text-quiet!">{label}</span> : label}{children}</label> : <>{children}</>);
export function Input({ label, className, ...rest }: ComponentProps<"input"> & { label?: ReactNode }) {
  return (
    <Labelled label={label} className={className}>
      <input {...(!label && className ? { className } : {})} {...rest} />
    </Labelled>
  );
}
export function Select<T extends string>({ label, options, value, onChange, className, ...rest }: Omit<ComponentProps<"select">, "onChange" | "value"> & { label?: ReactNode; options: Choices<T>; value: T; onChange: (value: T) => void }) {
  return (
    <Labelled label={label} className={className}>
      <select {...(!label && className ? { className } : {})} value={value} onChange={(e) => onChange(e.target.value as T)} {...rest}>
        {options.map(both).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Labelled>
  );
}
export function Slider({ label, value, onChange, min = 0, max = 100, step = 1, show = format, className, ...rest }: Omit<ComponentProps<"input">, "onChange" | "value" | "min" | "max" | "step"> & { label: ReactNode; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; show?: (value: number) => ReactNode }) {
  return (
    <label className={cx("flex min-w-0 flex-col gap-1 text-sm text-quiet", className)}>
      <span className="flex justify-between gap-3">
        {label}
        <span className="font-medium text-ink tabular-nums">{show(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ ["--at" as string]: `${((value - min) / (max - min || 1)) * 100}%` }} {...rest} />
    </label>
  );
}
export function Checkbox({ label, checked, onChange, className, ...rest }: Omit<ComponentProps<"input">, "onChange"> & { label: ReactNode; onChange: (on: boolean) => void }) {
  return (
    <label className={cx("inline-flex min-h-8 items-center gap-2 text-base", className)}>
      <input type="checkbox" checked={checked === true} onChange={(e) => onChange(e.target.checked)} {...rest} />
      {label}
    </label>
  );
}

export function Empty({ title = "Nothing to show", children, className, ...rest }: Rest & { title?: ReactNode }) {
  return (
    <div className={cx("flex flex-col gap-1 border-y border-line py-6", className)} {...rest}>
      <p className="font-medium">{title}</p>
      {children && <div className="text-quiet">{children}</div>}
    </div>
  );
}

type Row = Record<string, unknown>;
export interface Column {
  key: string;
  name?: ReactNode;
  /** Of a number. */
  format?: How;
  align?: "left" | "right";
  render?: (value: any, row: any) => ReactNode;
}
const STEP = 150;
const textOf = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : typeof v === "object" ? JSON.stringify(v) : String(v));
/** "onTime" and "on_time" → "On time". */
const nameOf = (key: string) => key.replace(/[_\s]+/g, " ").replace(/(?<=[a-z])(?=[A-Z][a-z])/g, " ").replace(/^[a-z]|(?<= )[A-Z](?=[a-z])/g, (c, at: number) => (at === 0 ? c.toUpperCase() : c.toLowerCase()));
/** A longer table scrolls inside its own frame, so the page stays short. */
const MANY = 40;
/** Sorted by a click on a name, searched when asked for, and only as many rows drawn as were looked at. */
export function Table({ rows, columns, search = false, height, onRow, empty = "Nothing to show", className, ...rest }: Rest & { rows: readonly Row[]; columns?: (string | Column)[]; search?: boolean; height?: number | "auto"; onRow?: (row: any) => void; empty?: ReactNode }) {
  const names = useMemo(() => (columns ?? Object.keys(rows[0] ?? {})).map((c): Column => (typeof c === "string" ? { key: c } : c)), [columns, rows]);
  const cells = useMemo(() => rows.map((r) => names.map((c) => textOf(r[c.key]))), [rows, names]);
  const numbers = useMemo(() => names.map((c, i) => (c.align ? c.align === "right" : areAmounts(cells.map((r) => r[i]!)))), [cells, names]);
  /** As many digits after the point as the longest has, so the points stand below each other. */
  const digits = useMemo(() => names.map((c) => Math.min(2, rows.reduce((most, r) => (typeof r[c.key] === "number" ? Math.max(most, (String(r[c.key]).split(".")[1] ?? "").length) : most), 0))), [rows, names]);
  const tall = height ?? (rows.length > MANY ? 560 : "auto");
  const [sort, setSort] = useState<Sort | null>(null);
  const [words, setWords] = useState("");
  const [most, setMost] = useState(STEP);
  const order = useMemo(() => tableRows(cells, words, sort), [cells, words, sort]);
  useEffect(() => setMost(STEP), [order]);
  const end = useRef<HTMLTableRowElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current) return;
    const watch = new IntersectionObserver(([e]) => e?.isIntersecting && setMost((m) => m + STEP), { root: tall === "auto" ? null : box.current, rootMargin: "400px" });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [most, order, tall]);
  return (
    <div className={cx("flex min-w-0 flex-col gap-2.5", className)} {...rest}>
      {search && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative flex-[0_1_280px]">
            <Search size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-quiet" />
            <input type="search" aria-label="Search the table" placeholder="Search" value={words} onChange={(e) => setWords(e.target.value)} style={{ paddingLeft: 30 }} />
          </label>
          <span className="text-sm text-quiet tabular-nums">{order.length === rows.length ? `${format(rows.length)} rows` : `${format(order.length)} of ${format(rows.length)}`}</span>
        </div>
      )}
      <div ref={box} className="sideways overflow-auto overscroll-x-contain" style={tall === "auto" ? undefined : { maxHeight: tall }}>
        <table>
          <thead className="sticky top-0 z-[1] bg-page">
            <tr>
              {names.map((c, i) => (
                <th key={c.key} style={{ textAlign: numbers[i] ? "right" : "left" }} aria-sort={sort?.column !== i ? undefined : sort.down ? "descending" : "ascending"} >
                  <button type="button" onClick={() => setSort(sort?.column === i ? (sort.down ? null : { column: i, down: true }) : { column: i, down: false })} className={cx("inline-flex items-center gap-1 font-medium text-quiet hover:text-ink", numbers[i] && "flex-row-reverse")}>
                    {c.name ?? nameOf(c.key)}
                    {sort?.column === i && (sort.down ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {order.slice(0, most).map((n) => {
              const row = rows[n]!;
              return (
                <tr key={n} onClick={onRow && (() => onRow(row))} tabIndex={onRow ? 0 : undefined} onKeyDown={onRow && ((e) => e.key === "Enter" && onRow(row))} className={onRow && "cursor-pointer hover:bg-hover"}>
                  {names.map((c, i) => (
                    <td key={c.key} style={{ textAlign: numbers[i] ? "right" : "left", ...(numbers[i] || cells[n]![i]!.length <= 16 ? { whiteSpace: "nowrap" } : {}) }} className="tabular-nums">
                      {c.render ? c.render(row[c.key], row) : typeof row[c.key] === "number" ? format(row[c.key], c.format ?? { minimumFractionDigits: digits[i]! }) : withBreaks(cells[n]![i]!)}
                    </td>
                  ))}
                </tr>
              );
            })}
            {order.length > most && (
              <tr ref={end}>
                <td colSpan={names.length} className="text-sm text-quiet">
                  {format(order.length - most)} more
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {order.length === 0 && <p className="py-5 text-quiet">{words ? "No row has these words." : empty}</p>}
      </div>
    </div>
  );
}

type Files = { file(name: string, as?: string): Promise<unknown>; files: string[] };
/** A file that was given along. Null until it is there. */
export function useFile(name: string, as: "text" | "json" = "text"): any {
  const [got, setGot] = useState<{ value: unknown } | { error: unknown } | null>(null);
  useEffect(() => {
    let gone = false;
    (window as unknown as { artifact: Files }).artifact.file(name, as).then(
      (value) => gone || setGot({ value }),
      (error: unknown) => gone || setGot({ error }),
    );
    return () => {
      gone = true;
    };
  }, [name, as]);
  if (got && "error" in got) throw got.error;
  return got?.value ?? null;
}
/** Like useState, but it is still there the next time. The app keeps it, for this artifact only. */
export function useSaved<T>(name: string, first: T): [T, (next: T | ((now: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const kept = localStorage.getItem(name);
      return kept === null ? first : (JSON.parse(kept) as T);
    } catch {
      return first;
    }
  });
  const begun = useRef(false);
  useEffect(() => {
    // Nothing was done yet: what it begins with may still change in a new version.
    if (begun.current) localStorage.setItem(name, JSON.stringify(value));
    begun.current = true;
  }, [name, value]);
  return [value, setValue];
}
/** Puts words into the user's message to the agent. The user reads and sends it. Only after a click. */
export const say = (text: string): void => (window as unknown as { artifact?: { say?(text: string): void } }).artifact?.say?.(text);

/** The rows of a CSV file, with its numbers as numbers. Null until they are there. */
export function useRows(name: string): Row[] | null {
  const text = useFile(name) as string | null;
  return useMemo(() => {
    if (text === null) return null;
    const [names = [], ...rows] = readCsv(text);
    return rows.map((r) => Object.fromEntries(names.map((n, i) => [n, numberIn(r[i] ?? "") ?? r[i] ?? ""])));
  }, [text]);
}
