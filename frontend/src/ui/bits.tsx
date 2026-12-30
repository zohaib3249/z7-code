import { use, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { letters } from "../logic/sidebar.ts";
import { goTo, Past } from "./hooks.ts";
import { Icon, type IconName } from "./icons.tsx";

const LOOK = {
  main: "border-transparent font-medium bg-main text-on-main shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_1px_2px_var(--color-shade)] not-disabled:hover:brightness-110",
  plain: "border-edge bg-card text-ink not-disabled:hover:border-quiet not-disabled:hover:bg-hover",
  /** Something goes away. */
  bad: "border-transparent font-medium bg-bad text-on-bad not-disabled:hover:brightness-110",
  quiet: "border-transparent bg-transparent text-quiet not-disabled:hover:bg-hover not-disabled:hover:text-ink",
};
const SHAPE = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border px-3 text-sm whitespace-nowrap pointer-coarse:min-h-10";

export function Button({ look = "plain", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOK }) {
  return <button type="button" className={`${SHAPE} disabled:cursor-not-allowed disabled:opacity-50 ${LOOK[look]} ${className}`} {...rest} />;
}

/** `label` is read out and shown when the pointer rests on it. */
export function IconButton({ icon, label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={`inline-flex size-8 shrink-0 items-center justify-center rounded-md text-quiet enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-50 pointer-coarse:size-10 ${className}`} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

/** A link inside the app. Opening it in a new tab works as everywhere. */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goTo(href);
  };
  return <a href={href} onClick={go} {...rest} />;
}

/** A link inside the app that looks like a button. */
export const ButtonLink = ({ look = "plain", className = "", ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; look?: keyof typeof LOOK }) => <Link className={`${SHAPE} ${LOOK[look]} ${className}`} {...rest} />;

/** The head of a page that scrolls as a whole: what it is, a line about it, and at the end what can be done. */
export function PageHead({ title, about, children }: { title: string; about?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start gap-x-4 gap-y-3 px-1">
      <div className="min-w-0 flex-[1_1_240px]">
        <h1 className="text-xl font-medium">{title}</h1>
        {about && <p className="text-balance text-quiet">{about}</p>}
      </div>
      {children && <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">{children}</div>}
    </header>
  );
}

/** The same for a page of columns that scroll by themselves: one row over them. `end` = what can be done. */
export function PageBar({ title, end, children }: { title: string; end?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 border-b border-line px-5 max-md:gap-x-2 max-md:px-4">
      <h1 className="text-lg font-medium">{title}</h1>
      {children}
      {end && <div className="ml-auto flex items-center gap-2">{end}</div>}
    </header>
  );
}

export function TextField({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`field ${className}`} {...rest} />;
}

/** Stands for a repo or a person where a list mixes them. Only grey: a colour here would look like a state. */
export function Tile({ name, round = false, small = false }: { name: string; round?: boolean; small?: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center bg-hover font-medium text-quiet ${small ? "size-4 text-[8px]" : "size-5 text-[10px]"} ${round ? "rounded-full" : "rounded-sm"}`}>
      {letters(name)}
    </span>
  );
}

const PILL = { good: "text-good", ask: "text-ask", bad: "text-bad", busy: "text-accent", quiet: "text-quiet" };
export type PillTone = keyof typeof PILL;
/** A state in a word, in its colour. */
export const Pill = ({ tone, children }: { tone: PillTone; children: ReactNode }) => <span className={`inline-flex shrink-0 items-center text-sm font-medium whitespace-nowrap ${PILL[tone]}`}>{children}</span>;

/** On or off, at once. `label` says what it switches. */
export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`relative h-[18px] w-[30px] shrink-0 rounded-full disabled:opacity-50 ${on ? "bg-main" : "bg-quiet/60"}`}>
      <span className={`absolute top-0.5 size-3.5 rounded-full bg-white transition-[left] duration-100 ${on ? "left-3.5" : "left-0.5"}`} />
    </button>
  );
}

/** Opens on top of everything; Escape closes it and the keyboard stays inside. */
export function Dialog({ title, onClose, children, className = "" }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  // What is inside comes after it: nothing can take the keyboard before the dialog is there.
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    setOpen(true);
  }, []);
  return (
    <dialog ref={dialog} onClose={(e) => e.target === e.currentTarget && onClose() /* not when one inside it closes */} aria-label={title} className={`m-auto w-[min(36rem,94vw)] rounded-lg border border-line bg-card text-ink shadow-float backdrop:bg-scrim open:flex open:flex-col ${className}`}>
      <header className="flex items-center gap-2 border-b border-line py-1.5 pr-1.5 pl-4">
        <h2 className="flex-1 font-medium">{title}</h2>
        <IconButton icon="close" label="Close" onClick={() => dialog.current?.close()} />
      </header>
      {open && children}
    </dialog>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-sm text-bad [overflow-wrap:anywhere]">
      {children}
    </p>
  ) : null;
}

/** The app's mark and name. */
export function Brand() {
  return (
    <span className="inline-flex items-center gap-2 text-base font-medium">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4">
        <path d="M2.2 3.2H13L3 12.8h10.8" />
      </svg>
      Z7 Code
    </span>
  );
}

const WIDTHS = ["w-11/12", "w-3/4", "w-5/6", "w-2/3", "w-1/2"];
/** Grey lines where something is on its way. Without a connection nothing is, and that is said. */
export function Bones({ lines = 4, className = "" }: { lines?: number; className?: string }) {
  if (use(Past)) return <p className={`animate-late text-sm text-quiet ${className}`}>This shows when Z7 Code is connected.</p>;
  return (
    <div role="status" className={`flex w-full animate-late flex-col gap-3 ${className}`}>
      <span className="sr-only">Loading…</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} aria-hidden="true" className={`h-3 rounded bg-raised motion-safe:animate-pulse ${WIDTHS[i % WIDTHS.length]}`} />
      ))}
    </div>
  );
}

/** For a whole empty area. */
export function Blank({ title, children }: { title: string; children?: ReactNode }) {
  // Without a connection nothing is on its way.
  const stands = use(Past) && title === "Loading…";
  return (
    <div className="m-auto flex max-w-sm animate-late flex-col items-center gap-3 p-8 text-center">
      <h1 className="text-lg font-medium">{stands ? "This shows when Z7 Code is connected" : title}</h1>
      {children}
    </div>
  );
}

/** Text as it is, wrapped, never cut. */
export function Exact({ children, className = "" }: { children: string; className?: string }) {
  return <pre className={`rounded-md bg-raised p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${className}`}>{children}</pre>;
}

export interface MenuItem {
  /** When two can have the same words. */
  id?: string;
  text: string;
  onPick: () => void;
  tone?: "bad";
}

/** Things to pick from, at a place on the screen. Lies over everything, so a scrolling list can't cut it off. */
export function Popover({ label, items, at, onClose }: { label: string; items: MenuItem[]; /** `above` and `right` = the edges of the button it belongs to. */ at: { x: number; y: number; above?: number; right?: number }; /** `back` = the keyboard goes back to where it was. */ onClose: (back: boolean) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  const { x, y, above = y, right } = at;
  useLayoutEffect(() => {
    const el = list.current!;
    el.showPopover();
    el.style.top = `${y + el.offsetHeight + 4 > innerHeight ? Math.max(4, above - el.offsetHeight) : y}px`;
    el.style.left = `${Math.max(4, Math.min(right === undefined ? x : right - el.offsetWidth, innerWidth - el.offsetWidth - 4))}px`;
    el.querySelector("button")?.focus();
    const away = (e: Event) => !(e.target instanceof Node && el.contains(e.target)) && closing.current(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [x, y, above, right]);
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    const all = [...list.current!.querySelectorAll("button")];
    const now = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") all[(now + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all.at(now - 1)?.focus();
    else if (e.key === "Escape" || e.key === "Tab") onClose(true);
    else return;
    e.preventDefault();
  };
  return (
    <div ref={list} role="menu" aria-label={label} popover="manual" onKeyDown={onKeyDown} className="fixed inset-auto m-0 flex max-h-[calc(100dvh-8px)] min-w-44 flex-col overflow-y-auto rounded-md border border-edge bg-float p-1 text-ink shadow-float">
      {items.map((i) => (
        <button
          key={i.id ?? i.text}
          type="button"
          role="menuitem"
          onClick={(e) => {
            e.stopPropagation();
            onClose(true);
            i.onPick();
          }}
          className={`min-h-7 max-w-80 shrink-0 truncate rounded-sm px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-10 ${i.tone === "bad" ? "text-bad" : ""}`}
        >
          {i.text}
        </button>
      ))}
    </div>
  );
}

/** The three dots and what they open. */
export function Menu({ label, items, icon = "more", className = "", disabled = false, children }: { label: string; items: MenuItem[]; icon?: IconName; className?: string; disabled?: boolean; /** In place of the icon. */ children?: ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number; above: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const toggle = () => {
    const box = button.current!.getBoundingClientRect();
    setAt(at ? null : { x: box.left, y: box.bottom + 4, above: box.top - 4, right: box.right });
  };
  return (
    <>
      {/* The press that opens it is not one beside it. */}
      <button ref={button} type="button" disabled={disabled} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={at !== null} onPointerDown={(e) => at && e.stopPropagation()} onClick={toggle} className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md text-quiet enabled:hover:bg-hover enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 ${className}`}>
        {children ?? <Icon name={icon} />}
      </button>
      {at && (
        <Popover
          label={label}
          items={items}
          at={at}
          onClose={(back) => {
            setAt(null);
            if (back) button.current?.focus();
          }}
        />
      )}
    </>
  );
}
