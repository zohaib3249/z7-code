import { useState, type ReactNode, type UIEvent } from "react";
import { fitsWords } from "../logic/long.ts";
import { Button, TextField } from "./bits.tsx";

// A list that can get long is drawn in parts; what is searched is always all of it.

const STEP = 40;

/** The first ones, and a button for the next. `of` = which list it is: another one starts over. `least` = so many in any case, for the one that is picked. */
export function useSteps<T>(all: readonly T[], of = "", least = 0): { shown: readonly T[]; more: ReactNode } {
  const [open, setOpen] = useState({ of, most: STEP });
  const most = Math.max(open.of === of ? open.most : STEP, least);
  const left = all.length - most;
  return {
    shown: left > 0 ? all.slice(0, most) : all,
    more: left > 0 && <MoreRows left={left} onClick={() => setOpen({ of, most: most + STEP })} />,
  };
}
export const MoreRows = ({ left, onClick, disabled = false }: { left: number; onClick: () => void; disabled?: boolean }) => (
  <Button look="quiet" className="self-start" disabled={disabled} onClick={onClick}>
    Show more ({left.toLocaleString("en")} left)
  </Button>
);

/** The same with a field to search in, once there is more than fits in the first part. `textOf` = what is searched in each. */
export function useSearched<T>(all: readonly T[], textOf: (one: T) => string, label: string, of = "", least = 0): { find: ReactNode; found: readonly T[]; shown: readonly T[]; more: ReactNode } {
  const [typed, setTyped] = useState("");
  const words = all.length > STEP ? typed.trim() : "";
  const found = words === "" ? all : all.filter((one) => fitsWords(textOf(one), words));
  return {
    find: all.length > STEP && <TextField type="search" aria-label={label} placeholder={label} value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => {
      if (e.key === "Escape") setTyped("");
      // In a form it would send that.
      if (e.key === "Enter") e.preventDefault();
    }} className="w-full" />,
    found,
    ...useSteps(found, `${of}\n${words}`, words === "" ? least : 0),
  };
}

/** Those that were ticked when it opened stand first in a long list, or they would not be seen. They stay there while others are ticked. */
export function useTickedFirst<T>(all: readonly T[], idOf: (one: T) => string, ticked: readonly string[]): readonly T[] {
  const [first] = useState(() => new Set(ticked));
  return all.length <= STEP ? all : [...all.filter((one) => first.has(idOf(one))), ...all.filter((one) => !first.has(idOf(one)))];
}

/** For a list that scrolls in its own box: how many are drawn, more of them as its end comes near. */
export function useScrolled(count: number, of = "", least = 0): { most: number; onScroll: (e: UIEvent<HTMLElement>) => void } {
  const [open, setOpen] = useState({ of, most: STEP });
  const most = Math.max(open.of === of ? open.most : STEP, least);
  return {
    most,
    onScroll: ({ currentTarget: el }) => {
      if (most < count && el.scrollHeight - el.scrollTop - el.clientHeight < 600) setOpen({ of, most: most + STEP });
    },
  };
}
