import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { WatchedRow } from "../../../../shared/protocol.ts";
import { isOpen, needText, toggled } from "../../logic/automations.ts";
import { watchedHref } from "../../logic/route.ts";
import { visible } from "../../logic/tools.ts";
import { Link } from "../bits.tsx";
import { Icon } from "../icons.tsx";

const INK = { ask: "text-ask", good: "text-good", bad: "text-bad", quiet: "text-quiet" };
const KEPT = "automations:folded";

interface Folds {
  open: (key: string, usual?: boolean) => boolean;
  turn: (key: string, usual?: boolean) => void;
}
const Here = createContext<Folds & { picked: string | null }>({ open: () => true, turn: () => {}, picked: null });
export const useTree = () => useContext(Here);

/** What is folded is remembered on this computer. */
export function Tree({ picked, children }: { picked: string | null; children: ReactNode }) {
  const [touched, setTouched] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(KEPT) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const value = useMemo(
    () => ({
      picked,
      open: (key: string, usual?: boolean) => isOpen(touched, key, usual),
      turn: (key: string, usual?: boolean) => {
        const next = toggled(touched, key, usual);
        setTouched(next);
        try {
          localStorage.setItem(KEPT, JSON.stringify([...next]));
        } catch {
          // it lives until the page is left
        }
      },
    }),
    [touched, picked],
  );
  return (
    <Here value={value}>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </Here>
  );
}

const inset = (level: number) => ({ paddingLeft: 30 + level * 14 });

/** `needs` = how many inside wait for the user; stands there in place of `about`, also while it is folded. */
export function Group({ id, level, name, about, needs = 0, usual, strong = false, children }: { id: string; level: number; name: string; about: string; needs?: number; /** Open while the user did not touch it. */ usual?: boolean; strong?: boolean; children: ReactNode }) {
  const { open, turn } = useTree();
  const on = open(id, usual);
  return (
    <li>
      <button type="button" aria-expanded={on} onClick={() => turn(id, usual)} style={{ paddingLeft: 10 + level * 14 }} className="flex min-h-7 w-full items-center gap-2 rounded-md pr-2.5 text-left text-sm hover:bg-hover">
        <Icon name="right" size={12} className={`shrink-0 text-quiet transition-transform ${on ? "rotate-90" : ""}`} />
        <span className={`min-w-0 flex-1 truncate ${strong ? "font-medium" : ""}`} title={name}>
          {name}
        </span>
        <span className={`text-xs whitespace-nowrap ${needs > 0 ? "text-ask" : "text-quiet"}`}>{needs > 0 ? needText(needs) : about}</span>
      </button>
      {on && <ul className="flex flex-col pb-1">{children}</ul>}
    </li>
  );
}

/** `place` = also say which repo it is in, where the tree around it does not. */
export function Leaf({ r, level, place = false }: { r: WatchedRow; level: number; place?: boolean }) {
  const on = useTree().picked === r.key;
  return (
    <li>
      <Link href={watchedHref(r.key)} aria-current={on ? "true" : undefined} style={inset(level)} className={`flex flex-col justify-center rounded-md py-1 pr-2.5 text-sm ${on ? "bg-picked" : "hover:bg-hover"}`}>
        <span className="truncate" title={visible(r.title)}>
          <span className="text-quiet">{r.number}</span> {visible(r.title)}
        </span>
        <span className={`truncate text-xs ${INK[r.state.tone]}`}>
          {r.state.text}
          {place && r.repo && <span className="text-quiet">, {r.repo.name}</span>}
        </span>
      </Link>
    </li>
  );
}

export const Note = ({ level, children }: { level: number; children: ReactNode }) => (
  <li style={inset(level)} className="py-1 pr-2.5 text-sm text-quiet [overflow-wrap:anywhere]">
    {children}
  </li>
);
export const NoteLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="text-accent underline underline-offset-2">
    {children}
  </Link>
);
export const More = ({ level, on, onClick, children }: { level: number; /** It is a switch, and this is how it stands. */ on?: boolean; onClick: () => void; children: ReactNode }) => (
  <li>
    <button type="button" aria-expanded={on} onClick={onClick} style={inset(level)} className="min-h-7 text-left text-xs text-quiet underline decoration-edge underline-offset-3 hover:text-ink">
      {children}
    </button>
  </li>
);
