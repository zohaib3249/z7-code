import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { holderOf, keyProblem, keysFor, keyText, ON_MAC, onKeys, ownKeys, pressed, setKeys, type Shortcut, SHORTCUTS, withKey, withUsual } from "../../logic/keys.ts";
import { Button, ErrorText, IconButton, TextField } from "../bits.tsx";
import { Section } from "./bits.tsx";

const PLACES = [...new Set(SHORTCUTS.map((s) => s.where))];

/** All keys of the app. One press on a key, then the new one. */
export function ShortcutsSection() {
  const changed = useSyncExternalStore(onKeys, ownKeys);
  const [query, setQuery] = useState("");
  /** The one that waits for its new key. */
  const [asking, setAsking] = useState<string | null>(null);
  const textsOf = (s: Shortcut) => {
    const keys = keysFor(s, changed, ON_MAC).map((k) => keyText(k, ON_MAC));
    return keys.length > 0 || s.id in changed || !s.two ? keys : [s.two[ON_MAC ? 0 : 1]];
  };
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = SHORTCUTS.filter((s) => words.every((w) => `${s.text} ${textsOf(s).join(" ")}`.toLowerCase().includes(w)));
  const count = Object.keys(changed).length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <TextField type="search" aria-label="Search the shortcuts" placeholder="Search by what it does, or by its key" value={query} onChange={(e) => setQuery(e.target.value)} className="min-w-0 flex-[1_1_220px]" />
        {count > 0 && <Button look="quiet" onClick={() => setKeys({})}>Bring all usual keys back</Button>}
      </div>
      {shown.length === 0 && <p className="px-1 text-quiet">No shortcut is called that. Try another word.</p>}
      {PLACES.map((where) => {
        const rows = shown.filter((s) => s.where === where);
        return rows.length === 0 ? null : (
          <Section key={where} title={where}>
            {rows.map((s) => (
              <div key={s.id} className="border-t border-line py-2">
                <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-[1_1_200px]">{s.text}</span>
                  {s.id in changed && asking !== s.id && <IconButton icon="undo" label={`Bring the usual key back for “${s.text}”`} onClick={() => setKeys(withUsual(changed, s.id, ON_MAC))} />}
                  {asking !== s.id && (
                    <button type="button" aria-label={`Change the key for “${s.text}”, now ${textsOf(s).join(" or ") || "none"}`} title="Press to change it" onClick={() => setAsking(s.id)} className="flex min-h-8 items-center gap-1.5 rounded-md px-1.5 hover:bg-hover pointer-coarse:min-h-10">
                      {textsOf(s).length === 0 ? <span className="text-sm text-quiet">Add a key</span> : textsOf(s).map((k) => <kbd key={k} className={`rounded border border-line bg-page px-1.5 py-0.5 font-sans text-xs ${s.id in changed ? "text-accent" : ""}`}>{k}</kbd>)}
                    </button>
                  )}
                </div>
                {asking === s.id && <NewKey shortcut={s} onDone={() => setAsking(null)} />}
              </div>
            ))}
          </Section>
        );
      })}
    </>
  );
}

function NewKey({ shortcut, onDone }: { shortcut: Shortcut; onDone: () => void }) {
  const [key, setKey] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const changed = ownKeys();
  const problem = key === null ? null : keyProblem(key, ON_MAC);
  const holder = key === null || problem !== null ? null : holderOf(key, changed, ON_MAC, shortcut.id);
  useEffect(() => box.current?.focus(), []);
  const save = (to: string | null) => (setKeys(withKey(changed, shortcut.id, to, ON_MAC)), onDone());
  // Before every other listener of the app: the key is only taken down here.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (document.activeElement !== box.current) return;
      const now = pressed(e);
      // Tab still leaves it.
      if (now === "tab" || now === "shift+tab") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (now === "escape") return onDone();
      if (now === "enter" && key !== null && problem === null) return save(key);
      if (now !== "") setKey(now);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  });
  return (
    <div className="flex flex-col gap-2 pt-1 pb-2">
      <div ref={box} tabIndex={0} role="group" aria-label={`New key for “${shortcut.text}”`} className="field flex min-h-10 items-center text-sm focus:border-accent">
        {key === null ? <span className="text-quiet">Press the new key now. Escape leaves it as it is.</span> : <kbd className="font-sans">{keyText(key, ON_MAC)}</kbd>}
      </div>
      <ErrorText>{problem}</ErrorText>
      {holder && <p role="status" className="text-sm text-ask">“{holder.text}” has this key now. If you use it here, it loses it.</p>}
      <div className="flex flex-wrap gap-2">
        <Button look="main" disabled={key === null || problem !== null} onClick={() => save(key)}>Use this key</Button>
        {(keysFor(shortcut, changed, ON_MAC).length > 0 || (shortcut.two && !(shortcut.id in changed))) && <Button onClick={() => save(null)}>No key</Button>}
        <Button look="quiet" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
