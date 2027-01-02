import { useEffect, useRef, useState, type ReactNode } from "react";
import { folderOf, nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import type { Command } from "./commands.ts";
import { FileKind } from "./FileKind.tsx";

export interface PaletteRow {
  id: string;
  text: string;
  mark?: ReactNode;
  /** Quiet, behind the text. */
  more?: string;
  /** At the end: the keys for it, or a word. */
  end?: string | undefined;
}

/** Type a part of something, press Enter. `typed` is only given where the rows are found elsewhere. */
export function Palette({ label, hint, rows, typed, onType, first = 0, empty = "Nothing has a name like this.", error, pick, onClose }: { label: string; hint: string; rows: readonly PaletteRow[]; typed?: string; onType?: (words: string) => void; /** The one that Enter takes before anything is typed. */ first?: number; empty?: string; error?: string | null; pick: (id: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [own, setOwn] = useState("");
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => dialog.current!.showModal(), []);
  const words = typed ?? own;
  const shown = onType ? rows : matching(rows, own);
  const now = Math.min(at ?? (words === "" ? first : 0), Math.max(0, shown.length - 1));
  const go = (row: PaletteRow | undefined) => {
    if (!row) return;
    // Closed first: the keyboard is back where it was before anything happens.
    dialog.current?.close();
    pick(row.id);
  };
  return (
    <dialog ref={dialog} aria-label={label} onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current.close()} className="mx-auto mt-[8vh] w-[min(38rem,94vw)] rounded-lg border border-edge bg-float p-0 text-ink shadow-float backdrop:bg-transparent">
      <div className="p-1.5 pb-0">
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="palette"
          aria-activedescendant={shown[now] === undefined ? undefined : `palette:${now}`}
          aria-label={label}
          autoFocus
          value={words}
          placeholder={hint}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => {
            (onType ?? setOwn)(e.target.value);
            setAt(null);
          }}
          onKeyDown={(e) => {
            const all = Math.max(1, shown.length);
            if (e.key === "ArrowDown") setAt((now + 1) % all);
            else if (e.key === "ArrowUp") setAt((now - 1 + all) % all);
            else if (e.key === "PageDown") setAt(Math.min(now + 10, all - 1));
            else if (e.key === "PageUp") setAt(Math.max(now - 10, 0));
            else if (e.key === "Enter" && !e.nativeEvent.isComposing) go(shown[now]);
            else return;
            e.preventDefault();
          }}
          className="field w-full text-sm"
        />
      </div>
      <ul id="palette" role="listbox" aria-label={label} className="max-h-[min(26rem,60vh)] overflow-y-auto p-1.5">
        {shown.map((row, i) => (
          <li key={row.id} id={`palette:${i}`} role="option" aria-selected={i === now} ref={i === now ? (el) => el?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions) : undefined}>
            <button type="button" tabIndex={-1} onClick={() => go(row)} className={`flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-none! pointer-coarse:min-h-10 ${i === now ? "bg-picked" : "hover:bg-hover"}`}>
              {row.mark}
              <span className={`min-w-0 truncate ${row.more === undefined ? "flex-1" : "max-w-[60%] shrink-0"}`}>
                <Found text={row.text} words={words} />
              </span>
              {row.more !== undefined && <span className="min-w-0 flex-1 truncate text-xs text-quiet">{row.more}</span>}
              {row.end && <span className="shrink-0 text-xs text-quiet">{row.end}</span>}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <div className="px-3.5 pb-3">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {shown.length === 0 && !error && <p className="px-3.5 pb-3 text-sm text-quiet">{empty}</p>}
    </dialog>
  );
}

/** Every word has to be there; what begins with them comes first. */
function matching(rows: readonly PaletteRow[], typed: string): readonly PaletteRow[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  const text = (r: PaletteRow) => r.text.toLowerCase();
  return rows.filter((r) => words.every((w) => text(r).includes(w))).sort((a, b) => Number(text(b).startsWith(words[0]!)) - Number(text(a).startsWith(words[0]!)));
}

function Found({ text, words }: { text: string; words: string }) {
  const word = words.trim().replace(/^>\s*/, "").split("/").at(-1)!.replace(/:\d*$/, "").toLowerCase();
  const at = word === "" ? -1 : text.toLowerCase().indexOf(word);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="text-accent">{text.slice(at, at + word.length)}</span>
      {text.slice(at + word.length)}
    </>
  );
}

/** Files by a part of their name; a line can follow: "page:12". With ">" in front, what the editor can do. */
export function QuickOpen({ client, threadId, recent, commands, start, open, onClose }: { client: WsClient; threadId: string; /** Shown before anything is typed, the one on the screen first. */ recent: readonly string[]; commands: () => Command[]; /** What stands in the box at the beginning. */ start: string; open: (path: string, line: number | null) => void; onClose: () => void }) {
  const [typed, setTyped] = useState(start);
  const [asked, setAsked] = useState("");
  const [all] = useState(commands);
  const forCommands = typed.startsWith(">");
  const [, name = "", digits] = /^(.*?)(?::(\d*))?$/.exec(forCommands ? "" : typed) ?? [];
  useEffect(() => {
    const timer = setTimeout(() => setAsked(name), 60);
    return () => clearTimeout(timer);
  }, [name]);
  const { data, error } = useAnswer(client, "files.search", { threadId, query: asked, in: "name" }, ["files"]);
  // What was found for the letters before stays until the new ones are there.
  const [hits, setHits] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (data) setHits(data.hits.map((h) => h.path));
  }, [data]);
  const paths = name.trim() === "" ? recent.slice(0, 30) : (hits ?? []);
  const rows = forCommands ? matching(all.map((c) => ({ id: c.id, text: c.text, end: c.keys })), typed.slice(1)) : paths.map((path) => ({ id: path, text: nameOf(path), more: folderOf(path), mark: <FileKind path={path} /> }));
  return (
    <Palette
      label={forCommands ? "Everything the editor can do" : "Open a file by its name"}
      hint={"Name of a file, like page or page:12. Type > for commands"}
      rows={rows}
      typed={typed}
      onType={setTyped}
      first={!forCommands && recent.length > 1 ? 1 : 0}
      empty={forCommands ? "The editor has nothing like this." : name.trim() === "" ? "Type part of its name." : hits === null || asked !== name ? "Searching…" : "No file has a name like this."}
      error={error}
      pick={(id) => (forCommands ? all.find((c) => c.id === id)!.run() : open(id, Number(digits) || null))}
      onClose={onClose}
    />
  );
}
