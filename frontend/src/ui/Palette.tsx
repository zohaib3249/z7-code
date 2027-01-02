import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { MessageHit, ShellSnapshot } from "../../../shared/protocol.ts";
import { goTos } from "../logic/palette.ts";
import type { Choice } from "../logic/pick.ts";
import { cards, OPEN_FOLDER, tree } from "../logic/sidebar.ts";
import type { WsClient } from "../rpc/socket.ts";
import { goTo, useNow } from "./hooks.ts";
import { Icon } from "./icons.tsx";

const WAIT_MS = 180;
const NONE: readonly MessageHit[] = [];

/** Every chat, page, setting and place to start, from the keyboard. */
export function Palette({ client, data, places, here, onOpenRepo, onClose }: { client: WsClient; data: ShellSnapshot; places: readonly Choice[]; here: string | null; onOpenRepo: () => void; onClose: () => void }) {
  const now = useNow();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [words, setWords] = useState("");
  const [at, setAt] = useState(0);
  const said = useSaid(client, words);
  const chats = useMemo(() => {
    const all = tree(data.projects, data.threads, null, null);
    return [...cards(all, false), ...cards(all, true)];
  }, [data]);
  // Not with every step of the arrows or the pointer.
  const groups = useMemo(() => goTos({ words, chats, places, said, now, here }), [words, chats, places, said, now, here]);
  const rows = groups.flatMap((g) => g.rows);
  const on = Math.min(at, rows.length - 1);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  // Newer browsers give back a promise from it, which React would take for the way to clean up.
  useEffect(() => void document.getElementById(`${id}:${on}`)?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions), [id, on]);
  const go = (to: string | undefined) => {
    if (to === undefined) return;
    onClose();
    if (to === OPEN_FOLDER) onOpenRepo();
    else goTo(to);
  };
  let n = -1;
  return (
    <dialog ref={dialog} aria-label="Go to anything" onClose={onClose} onClick={(e) => e.target === e.currentTarget && onClose()} className="mx-auto mt-[12dvh] mb-auto max-h-[70dvh] w-[min(40rem,94vw)] rounded-xl border border-line bg-card text-ink shadow-float backdrop:bg-scrim open:flex open:flex-col">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Icon name="search" className="shrink-0 text-quiet" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={on < 0 ? undefined : `${id}:${on}`}
          aria-label="Go to a chat, page or setting"
          placeholder="Go to a chat, page or setting"
          value={words}
          onChange={(e) => {
            setWords(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (step !== 0 && rows.length > 0) setAt((on + step + rows.length) % rows.length);
            else if (e.key === "Enter") go(rows[on]?.to);
            else return;
            e.preventDefault();
          }}
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-quiet"
        />
        <kbd className="rounded-sm border border-line px-1.5 font-sans text-xs text-quiet pointer-coarse:hidden">esc</kbd>
      </div>
      <div id={id} role="listbox" aria-label="What was found" className="min-h-0 flex-1 overflow-y-auto p-2">
        {rows.length === 0 && <p className="px-2.5 py-6 text-center text-quiet">Nothing with these words. Try fewer of them.</p>}
        {groups.map((g) => (
          <div key={g.name} role="group" aria-label={g.name} className="pb-1.5">
            <p aria-hidden className="px-2.5 pt-1.5 pb-1 text-xs text-quiet">{g.name}</p>
            {g.rows.map((r) => {
              n += 1;
              const own = n;
              return (
                <div key={r.to} id={`${id}:${own}`} role="option" aria-selected={own === on} onPointerMove={() => own !== on && setAt(own)} onClick={() => go(r.to)} className={`flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2.5 pointer-coarse:min-h-11 ${own === on ? "bg-picked" : ""}`}>
                  <Icon name={r.icon} className="shrink-0 text-quiet" />
                  <span className="max-w-[65%] shrink-0 truncate">{r.label}</span>
                  {r.note && <span className="min-w-0 flex-1 truncate text-right text-xs text-quiet">{r.note}</span>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </dialog>
  );
}

/** The chats in which it was said, a moment after the last key. */
function useSaid(client: WsClient, words: string): readonly MessageHit[] {
  const [found, setFound] = useState<{ words: string; hits: MessageHit[] }>({ words: "", hits: [] });
  const asked = words.trim();
  useEffect(() => {
    if (asked.length < 3) return;
    let here = true;
    const timer = setTimeout(() => void client.request("chats.search", { text: asked }).then(({ hits }) => here && setFound({ words: asked, hits }), () => {}), WAIT_MS);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [client, asked]);
  return asked.length >= 3 && found.words === asked ? found.hits : NONE;
}
