import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { type Command, fitting, type FoundFile, insertMention, mention, mentionAt, type SkillName, slashAt } from "../../logic/mention.ts";
import type { SavedMessage } from "../../../../shared/protocol.ts";
import { Icon, type IconName } from "../icons.tsx";

interface Offer {
  key: string;
  icon: IconName;
  title: string;
  about: string;
  /** What it is among. */
  group: string;
  /** Put in the message in place of what was typed. Left out = `run`. */
  put?: string;
  run?: () => void;
}
type At = { sign: "@" | "/"; from: number; query: string; first: boolean };

const fileOffer = ({ path, folder }: FoundFile): Offer => ({ key: path, icon: folder ? "folder" : "file", title: path.split("/").at(-1)!, about: path.split("/").slice(0, -1).join("/"), group: "Files and folders", put: mention(folder ? `${path}/` : path) });

/** `@` opens a list of files and folders, `/` one of skills and saved messages, and of commands where a message begins. */
export function useSuggest({ text, onText, findFiles, skills, commands, saved, below }: { text: string; onText: (text: string) => void; findFiles: ((query: string) => Promise<FoundFile[]>) | undefined; skills: readonly SkillName[]; commands: readonly Command[]; /** Messages the user keeps. */ saved: readonly SavedMessage[]; /** The list hangs below the box. */ below: boolean }, field: RefObject<HTMLTextAreaElement | null>) {
  const [at, setAt] = useState<At | null>(null);
  const [files, setFiles] = useState<FoundFile[]>([]);
  const [picked, setPicked] = useState(0);
  const cursor = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const asked = at?.sign === "@" ? at.query : null;
  useEffect(() => {
    if (asked === null || !findFiles) return setFiles([]);
    let here = true;
    const timer = setTimeout(() => {
      findFiles(asked).then(
        (found) => {
          if (!here) return;
          setFiles(found);
          setPicked(0);
        },
        () => here && setFiles([]),
      );
    }, 120);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [asked, findFiles]);
  useLayoutEffect(() => {
    if (cursor.current === null) return;
    field.current?.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  }, [text, field]);

  const offers: Offer[] =
    at === null
      ? []
      : at.sign === "@"
        ? files.map(fileOffer)
        : [
            ...(at.first ? fitting(commands, at.query, (c) => c.about).map((c): Offer => ({ key: `/${c.name}`, icon: "sliders", title: `/${c.name}`, about: c.about, group: "Commands", ...(c.run ? { run: c.run } : { put: `/${c.name}` }) })) : []),
            ...fitting(saved, at.query, (m) => m.text).map((m): Offer => ({ key: `saved:${m.name}`, icon: "bookmark", title: m.name, about: m.text, group: "Saved messages", put: m.text })),
            ...fitting(skills, at.query, (s) => s.description).map((s): Offer => ({ key: s.name, icon: "book", title: s.name, about: s.description, group: "Skills", put: `/${s.name}` })),
          ];
  const open = offers.length > 0;
  const on = Math.min(picked, offers.length - 1);
  useEffect(() => {
    if (open) list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);
  }, [open, on]);

  const pick = (offer: Offer) => {
    if (!at) return;
    const to = at.from + 1 + at.query.length;
    const next = offer.put === undefined ? { text: text.slice(0, at.from) + text.slice(to).trimStart(), cursor: at.from } : insertMention(text, at.from, to, offer.put);
    cursor.current = next.cursor;
    setAt(null);
    onText(next.text);
    field.current?.focus();
    offer.run?.();
  };
  return {
    look: (el: HTMLTextAreaElement) => {
      const end = el.selectionStart === el.selectionEnd ? el.selectionStart : -1;
      const name = end < 0 || !findFiles ? null : mentionAt(el.value, end);
      const slash = end < 0 ? null : slashAt(el.value, end);
      const next: At | null = name ? { sign: "@", first: false, ...name } : slash && { sign: "/", ...slash };
      if (at?.from === next?.from && at?.query === next?.query && at?.sign === next?.sign) return;
      setPicked(0);
      setAt(next);
    },
    onKey: (e: KeyboardEvent): boolean => {
      if (!open) return false;
      if (e.key === "ArrowDown") setPicked((on + 1) % offers.length);
      else if (e.key === "ArrowUp") setPicked((on + offers.length - 1) % offers.length);
      else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") pick(offers[on]!);
      else if (e.key === "Escape") setAt(null);
      else return false;
      e.preventDefault();
      return true;
    },
    field: { "aria-expanded": open, "aria-controls": open ? id : undefined, "aria-activedescendant": open ? `${id}-${on}` : undefined, onBlur: () => setAt(null) },
    list: open ? (
      <div ref={list} id={id} role="listbox" aria-label={at!.sign === "@" ? "Files and folders" : "Skills, commands and saved messages"} className={`absolute right-0 left-0 z-20 max-h-72 overflow-y-auto rounded-lg border border-edge bg-float p-1 shadow-float ${below ? "top-full mt-1" : "bottom-full mb-1"}`}>
        {offers.map((o, i) => (
          <div key={o.key} role="presentation">
            {o.group !== offers[i - 1]?.group && <p className="px-2 pt-1.5 pb-1 text-xs text-quiet">{o.group}</p>}
            <div
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === on}
              // Not on click: the field would lose the cursor first.
              onPointerDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
              className={`flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm pointer-coarse:min-h-10 ${i === on ? "bg-picked" : "hover:bg-hover"}`}
            >
              <Icon name={o.icon} size={14} className="shrink-0 text-quiet" />
              <span className="max-w-[60%] shrink-0 truncate">{o.title}</span>
              <span className={`min-w-0 truncate text-xs text-quiet ${at!.sign === "@" ? "font-mono" : ""}`}>{o.about}</span>
            </div>
          </div>
        ))}
      </div>
    ) : null,
  };
}
