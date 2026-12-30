import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AgentList, AgentRow } from "../../../shared/protocol.ts";
import { isAnother } from "../logic/helpers.ts";
import { HREF } from "../logic/route.ts";
import { useWho } from "../logic/who.ts";
import { Link } from "./bits.tsx";
import { Icon } from "./icons.tsx";

const LEAD = "lead";
const shown = (a: AgentRow, who: string) => (a.name === LEAD && isAnother(who) ? { title: who, about: "Does the work itself, and starts other agents when that helps" } : a.name === LEAD && a.place === "builtin" ? { title: a.title, about: "Starts the agents and skills the task needs, also of connected repos" } : { title: a.title, about: a.description });

/** Who to talk to. All others are started by the team when a task needs them; they are on the Agents page. */
const MAIN = [LEAD, "planner", "coder", "debugger", "ui-designer", "reviewer"];

/** The agents to pick from: the team first, a few for one step, and the ones the user made on this computer. */
export const pickable = (list: AgentList | null): AgentRow[] => {
  const all = (list?.agents ?? []).filter((a) => a.used && a.pick);
  return [...MAIN.flatMap((name) => all.filter((a) => a.name === name)), ...all.filter((a) => a.place === "computer" && !MAIN.includes(a.name))];
};

export function AgentPicker({ agents, value, onPick, side = "down", current }: { agents: AgentRow[]; value: string | null; onPick: (name: string) => void; side?: "up" | "down"; /** What to call the agent that is not in the list any more. Left out = then the first one is meant. */ current?: string | undefined }) {
  const who = useWho();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const now = agents.find((a) => a.name === value) ?? (current === undefined ? agents[0] : undefined);
  useEffect(() => {
    if (!open) return;
    (list.current?.querySelector<HTMLElement>("[aria-selected=true]") ?? list.current?.querySelector<HTMLElement>("[role=option]"))?.focus();
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    const all = [...list.current!.querySelectorAll<HTMLElement>("[role=option], a")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") all[(at + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all.at(at - 1)?.focus();
    else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  if (!now && current === undefined) return null;
  const title = now ? shown(now, who).title : current!;
  return (
    <div ref={box} className="relative" onKeyDown={onKeyDown} onBlur={(e) => e.relatedTarget && !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button ref={button} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={`Agent: ${title}`} onClick={() => setOpen(!open)} className="flex min-h-8 max-w-44 items-center gap-1.5 rounded-md px-2 text-sm hover:bg-hover aria-expanded:bg-hover pointer-coarse:min-h-10">
        <span className="truncate">{title}</span>
        <Icon name="down" size={13} className="text-quiet" />
      </button>
      {open && (
        <div ref={list} className={`absolute right-0 z-20 flex max-h-[min(500px,60vh)] w-[300px] max-w-[80vw] flex-col overflow-y-auto rounded-lg border border-edge bg-float p-1 text-sm shadow-float ${side === "up" ? "bottom-11" : "top-10"}`}>
          <div role="listbox" aria-label="Agent">
            {agents.map((a) => (
              <button
                key={a.name}
                type="button"
                role="option"
                aria-selected={a === now}
                onClick={() => {
                  onPick(a.name);
                  close();
                }}
                className={`flex w-full flex-col gap-px rounded-sm px-2 py-1.5 text-left hover:bg-hover ${a === now ? "bg-picked" : ""}`}
              >
                <span>{shown(a, who).title}</span>
                <span className="text-xs text-quiet">{shown(a, who).about}</span>
              </button>
            ))}
          </div>
          <div className="mt-1 border-t border-line pt-1">
            <Link href={HREF.agents} className="flex min-h-7 items-center rounded-sm px-2 hover:bg-hover">
              Make your own agent
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
