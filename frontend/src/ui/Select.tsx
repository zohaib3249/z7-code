import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { SEARCH_FROM, searched, type Choice } from "../logic/pick.ts";
import { Icon } from "./icons.tsx";

interface Props<V extends string> {
  value: V;
  options: readonly Choice<V>[];
  onPick: (value: V) => void;
  "aria-label"?: string;
  "aria-describedby"?: string | undefined;
  id?: string;
  className?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** On the button in place of what is picked, for a list that does something. */
  children?: ReactNode;
}

/** A dropdown. Long lists have a search field; in short ones typing jumps to what begins with it. */
export function Select<V extends string>({ value, options, onPick, className = "", "aria-label": label, children, ...rest }: Props<V>) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const now = options.find((o) => o.value === value);
  const shown = now?.label ?? "Pick one";
  const close = (back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        {...(label && { "aria-label": children ? label : `${label}: ${shown}` })}
        title={children ? label : shown}
        // The press that closes it is not one beside it.
        onPointerDown={(e) => open && e.stopPropagation()}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
          e.preventDefault();
          setOpen(true);
        }}
        className={`inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-md border border-edge bg-card px-2.5 text-left text-sm text-ink enabled:hover:border-quiet pointer-coarse:min-h-10 disabled:cursor-not-allowed disabled:opacity-50 aria-expanded:border-accent ${className}`}
        {...rest}
      >
        {children ?? (
          <>
            <span className="min-w-0 flex-1 truncate">{shown}</span>
            <Icon name="down" size={13} className="shrink-0 text-quiet" />
          </>
        )}
      </button>
      {open && (
        <List
          label={label ?? "Pick one"}
          value={value}
          options={options}
          button={button.current!}
          onClose={close}
          onPick={(v) => {
            close(true);
            if (v !== value) onPick(v);
          }}
        />
      )}
    </>
  );
}

/** The same list to tick some of them. It stays open; what is ticked in the end is told once, when it closes. */
export function TickList({ label, names, ticked: first, at, say, onClose }: { label: string; names: readonly string[]; ticked: readonly string[]; /** It opens under this. */ at: HTMLElement; /** Over the list: how many are ticked. */ say: (ticked: number) => string; /** Null = nothing was changed. */ onClose: (ticked: string[] | null) => void }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(first));
  const toggle = (name: string) => {
    const next = new Set(ticked);
    if (!next.delete(name)) next.add(name);
    setTicked(next);
  };
  const close = () => onClose(ticked.size === first.length && first.every((n) => ticked.has(n)) ? null : names.filter((n) => ticked.has(n)));
  return <List label={label} value={first[0] ?? ""} options={names.map((n) => ({ value: n, label: n }))} button={at} ticked={ticked} top={say(ticked.size)} onPick={toggle} onClose={close} />;
}

const GAP = 4;
const EDGE = 8;

function List<V extends string>({ label, value, options, button, ticked, top, onPick, onClose }: { label: string; value: V; options: readonly Choice<V>[]; button: HTMLElement; /** Several can be picked. */ ticked?: ReadonlySet<string>; top?: string; onPick: (value: V) => void; onClose: (back: boolean) => void }) {
  const id = useId();
  const search = options.length >= SEARCH_FROM;
  const [typed, setTyped] = useState("");
  // By what it is and not by its place: the list may still get longer while it is open.
  const [on, setOn] = useState<V | null>(value);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const jump = useRef({ typed: "", when: 0 });
  const closing = useRef(onClose);
  closing.current = onClose;
  const found = search ? searched(options, typed) : options;
  const at = Math.max(0, found.findIndex((o) => o.value === on));
  const setAt = (i: number) => setOn(found[i]?.value ?? null);
  const active = found[at] ? `${id}-${at}` : undefined;

  useLayoutEffect(() => {
    const el = box.current!;
    el.showPopover();
    const from = button.getBoundingClientRect();
    const under = innerHeight - from.bottom - GAP - EDGE;
    const over = from.top - GAP - EDGE;
    el.style.minWidth = `${Math.min(Math.max(from.width, search ? 240 : 160), innerWidth - 2 * EDGE)}px`;
    const up = under < Math.min(el.offsetHeight, 260) && over > under;
    el.style.maxHeight = `${Math.min(380, up ? over : under)}px`;
    // Held at the side of the button, so it does not jump while the search makes it shorter.
    if (up) el.style.bottom = `${innerHeight - from.top + GAP}px`;
    else el.style.top = `${from.bottom + GAP}px`;
    el.style.left = `${Math.max(EDGE, Math.min(from.left, innerWidth - el.offsetWidth - EDGE))}px`;
    el.style.width = `${el.offsetWidth}px`;
    (el.querySelector("input") ?? list.current!).focus({ preventScroll: true });
    const away = (e: Event) => !el.contains(e.target as Node) && closing.current(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [button, search]);
  useLayoutEffect(() => {
    // In braces: newer browsers give a promise back, which is not a way to undo it.
    list.current?.querySelector("[data-at]")?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);
  }, [at, typed]);

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    const last = found.length - 1;
    if (e.key === "ArrowDown") setAt(at >= last ? 0 : at + 1);
    else if (e.key === "ArrowUp") setAt(at <= 0 ? Math.max(0, last) : at - 1);
    else if (e.key === "Home" && !search) setAt(0);
    else if (e.key === "End" && !search) setAt(last);
    else if (e.key === "Enter" || (e.key === " " && !search)) {
      if (found[at]) onPick(found[at].value);
    } else if (e.key === "Escape" || e.key === "Tab") onClose(true);
    else if (!search && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const word = (Date.now() - jump.current.when < 700 ? jump.current.typed : "") + e.key.toLowerCase();
      jump.current = { typed: word, when: Date.now() };
      const to = options.findIndex((o) => o.label.toLowerCase().startsWith(word));
      if (to >= 0) setAt(to);
    } else return;
    e.preventDefault();
  };

  return (
    // A press in here is not a press on the label around the button.
    <div ref={box} popover="manual" onKeyDown={onKeyDown} onClick={(e) => e.preventDefault()} className="fixed inset-auto m-0 max-w-[min(420px,calc(100vw-16px))] flex-col overflow-hidden rounded-md border border-edge bg-float p-0 text-sm font-normal text-ink shadow-float open:flex">
      {search && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 text-quiet">
          <Icon name="search" size={14} />
          <input
            role="combobox"
            aria-expanded
            aria-controls={`${id}-list`}
            aria-activedescendant={active}
            aria-label={`Search: ${label}`}
            placeholder="Search"
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setOn(null);
            }}
            className="min-h-8 w-full min-w-0 bg-transparent text-ink outline-none placeholder:text-quiet"
          />
        </div>
      )}
      {top && <p role="status" className="shrink-0 border-b border-line px-3 py-1.5 text-xs text-quiet">{top}</p>}
      <div ref={list} id={`${id}-list`} role="listbox" aria-multiselectable={ticked ? true : undefined} aria-label={label} tabIndex={search ? undefined : 0} aria-activedescendant={search ? undefined : active} className="min-h-0 overflow-y-auto p-1 outline-none">
        {found.map((o, i) => (
          <button
            key={o.value}
            id={`${id}-${i}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={ticked ? ticked.has(o.value) : o.value === value}
            data-at={i === at ? "" : undefined}
            onPointerMove={() => i !== at && setAt(i)}
            onClick={() => onPick(o.value)}
            className={`flex min-h-7 w-full items-center gap-2 rounded-sm px-2 py-1 pointer-coarse:min-h-10 text-left ${i === at ? "bg-hover" : ""}`}
          >
            {ticked && <input type="checkbox" tabIndex={-1} aria-hidden readOnly checked={ticked.has(o.value)} className="pointer-events-none shrink-0" />}
            {o.icon && <Icon name={o.icon} size={14} className="shrink-0 text-quiet" />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="[overflow-wrap:anywhere]">{o.label}</span>
              {o.note && <span className="text-xs text-quiet [overflow-wrap:anywhere]">{o.note}</span>}
            </span>
            {!ticked && o.value === value && <Icon name="check" size={14} className="shrink-0 text-accent" />}
          </button>
        ))}
        {found.length === 0 && <p className="px-2.5 py-3 text-quiet">Nothing found for “{typed.trim()}”</p>}
      </div>
    </div>
  );
}
