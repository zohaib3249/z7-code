import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Added, Looked, LookItem } from "../../../../shared/protocol.ts";
import { countOf, searchItems, startsPrograms } from "../../logic/library.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { MayDo } from "./PluginParts.tsx";

export const LISTS = {
  plugin: { text: "anthropics/claude-plugins-official", label: "Browse plugins picked by Anthropic" },
  skill: { text: "anthropics/skills", label: "Browse skills from Anthropic" },
};
const NAMES = { plugin: "Plugins", skill: "Skills", tool: "MCP servers" } as const;
/** More are found with the search. */
const MOST = 100;

/** Plugins or skills from a repo or a folder. First it shows what is there, then the user picks. */
export function AddDialog({ client, kind, start, onAdded, onClose }: { client: WsClient; kind: "plugin" | "skill"; start: string; onAdded: (said: Added) => void; onClose: () => void }) {
  const [text, setText] = useState(start);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [query, setQuery] = useState("");
  const look = useAction({ again: true });
  const add = useAction({ again: true });
  const lookAt = (what: string) => {
    setText(what);
    setLooked(null);
    setQuery("");
    void look.run(async () => {
      const found = await client.request("plugins.look", { text: what });
      setLooked(found);
      const free = found.items.filter((i) => i.kind === kind && !i.here && i.broken === null);
      setPicked(free.length === 1 ? [free[0]!.key] : []);
    });
  };
  const began = useRef(false);
  useEffect(() => {
    if (began.current || start === "") return;
    began.current = true;
    lookAt(start);
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() !== "" && look.phase === "ready") lookAt(text);
  };
  const addNow = () =>
    void add.run(async () => {
      onAdded(await client.request("plugins.add", { look: looked!.id, keys: [...picked] }));
      onClose();
    });
  const own = looked?.items.filter((i) => i.kind === kind) ?? [];
  const items = searchItems(own, query);
  const others = (["plugin", "skill", "tool"] as const).filter((k) => k !== kind && looked?.items.some((i) => i.kind === k));
  const busy = look.phase !== "ready";
  return (
    <Dialog title={`Add a ${kind}`} onClose={onClose} className="max-h-[90vh] w-[min(42rem,94vw)]!">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          Where it is: a repo on GitHub, a web address, or a folder on this computer
          <span className="flex items-end gap-2">
            <textarea
              autoFocus
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
              }}
              placeholder="owner/name"
              spellCheck={false}
              className="field field-sizing-content max-h-48 min-w-0 flex-1 resize-none font-mono text-sm"
            />
            <Button type="submit" look={looked ? "plain" : "main"} disabled={busy || text.trim() === ""}>
              {busy ? "Looking…" : "Look"}
            </Button>
          </span>
        </label>
        {!looked && !busy && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-quiet">
            Or
            <Button onClick={() => lookAt(LISTS[kind].text)}>{LISTS[kind].label}</Button>
          </div>
        )}
        <ErrorText>{look.error}</ErrorText>
        {busy && <p role="status" className="text-sm text-quiet">Reading what is there. A big one can take a minute.</p>}
      </form>
      {looked && (
        <>
          {own.length > 8 && (
            <div className="px-4 pb-3">
              <TextField type="search" aria-label="Search in the list" placeholder={`Search ${own.length}`} value={query} onChange={(e) => setQuery(e.target.value)} className="w-full" />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-line px-2 py-2">
            {items.slice(0, MOST).map((i) => (
              <Item key={i.key} item={i} on={picked.includes(i.key)} onChange={(on) => setPicked(on ? [...picked, i.key] : picked.filter((k) => k !== i.key))} />
            ))}
            {items.length > MOST && <p className="px-2 py-1 text-sm text-quiet">And {items.length - MOST} more. Search to see them.</p>}
            {items.length === 0 && (
              <p className="px-2 py-3 text-quiet">
                {own.length > 0 ? "Nothing here has these words." : `No ${kind} was found there.${others.length > 0 ? ` It has something for ${others.map((k) => NAMES[k]).join(" and ")}: add it on that page of Settings.` : ""}`}
              </p>
            )}
          </div>
          <footer className="flex flex-col gap-3 border-t border-line p-4">
            <ErrorText>{add.error}</ErrorText>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-[1_1_240px] text-sm text-quiet">Agents follow what stands in it, so only add what you trust.</p>
              <div className="flex gap-2">
                <Button onClick={onClose}>Cancel</Button>
                <Button look="main" disabled={picked.length === 0 || add.phase !== "ready"} onClick={addNow}>
                  {add.phase !== "ready" ? "Adding…" : picked.length > 1 ? `Add ${picked.length}` : "Add"}
                </Button>
              </div>
            </div>
          </footer>
        </>
      )}
    </Dialog>
  );
}

function Item({ item, on, onChange }: { item: LookItem; on: boolean; onChange: (on: boolean) => void }) {
  const has = item.kind !== "plugin" ? null : item.skills === null ? null : countOf({ ...item, skills: item.skills });
  const closed = item.here || item.broken !== null;
  return (
    <label className={`flex items-start gap-3 rounded-md px-2 py-2 ${closed ? "opacity-60" : "cursor-pointer hover:bg-hover"}`}>
      <input type="checkbox" className="mt-1" checked={on} disabled={closed} onChange={(e) => onChange(e.target.checked)} />
      <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
        <span>{item.title}</span>
        {item.about && <span className="line-clamp-2 text-sm text-quiet">{item.about}</span>}
        {(item.here || has) && <span className="text-xs text-quiet">{item.here ? "Added already" : `${has}${item.left.length > 0 ? `. Not used here: ${item.left.join(" and ")}` : ""}`}</span>}
        {item.broken && <span className="text-sm text-bad">{item.broken} Tell the people who made it.</span>}
        {on && startsPrograms(item) && (
          <span className="mt-1.5 flex flex-col gap-1 text-sm">
            It runs programs on this computer, and stays off until you switch it on:
            <MayDo of={item} className="text-quiet" />
          </span>
        )}
      </span>
    </label>
  );
}
