import { useState, type FormEvent, type KeyboardEvent } from "react";
import type { ChecklistChange, ChecklistPoint, ChecklistView } from "../../../../shared/protocol.ts";
import { markText, moveTo } from "../../logic/checklist.ts";
import { isActive } from "../../logic/timeline.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Bones, Button, ErrorText, IconButton, Menu, TextField } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";

type Change = (change: ChecklistChange) => Promise<boolean>;

/** The points of this chat: Claude makes them, the user changes them and writes on them, and Claude comes back to that. */
export function ChecklistPanel({ client, data, connected }: { client: WsClient; data: ThreadData; connected: boolean }) {
  const who = useWho();
  const threadId = data.thread.id;
  const list = useAnswer(client, "checklist.get", { threadId }, ["checklist"]);
  const action = useAction({ again: true });
  const [text, setText] = useState("");
  if (!list.data) return <div className="px-5 py-4 text-quiet">{list.error ? <ErrorText>{list.error}</ErrorText> : <Bones />}</div>;
  const { points, done, total, work } = list.data;
  const live = data.runs.some(isActive);
  const off = !connected || action.phase !== "ready" || data.thread.archivedAt !== null;
  /** False = it did not work, so what was written stays. */
  const change: Change = async (what) => {
    let went = false;
    await action.run(async () => {
      await client.request("checklist.change", { threadId, change: what });
      list.refresh();
      went = true;
    });
    return went;
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() !== "" && !off) void change({ do: "add", key: crypto.randomUUID(), text }).then((went) => went && setText(""));
  };
  const own = points.filter((p) => !p.old);
  const old = points.filter((p) => p.old);
  const rows = (some: ChecklistPoint[]) => some.map((p) => <Point key={p.id} p={p} all={own} live={live} off={off} change={change} />);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" role="region" aria-label="Checklist">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-3 px-5 py-4">
        {(total > 0 || work) && (
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <h2 className="font-medium" role="status">
              {done} of {total} done
            </h2>
            {work && !live && (
              <Button look="main" disabled={off} onClick={() => void action.run(() => client.request("checklist.goOn", { threadId }))}>
                Let {who} go on with these
              </Button>
            )}
          </div>
        )}
        {own.length === 0 && <p className="text-quiet">No points yet. {who} makes a list here when the work has several steps. You can add points too.</p>}
        {own.length > 0 && (
          <ul aria-label="Points" className="rows">
            {rows(own)}
          </ul>
        )}
        <form onSubmit={add} className="flex gap-2">
          <TextField aria-label="Add a point" placeholder="Add a point" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} className="flex-1 pointer-coarse:min-h-10" />
          <Button type="submit" disabled={off || text.trim() === ""}>
            Add
          </Button>
        </form>
        <ErrorText>{action.error}</ErrorText>
        {old.length > 0 && (
          <details>
            <summary className="cursor-pointer py-1 text-sm text-quiet hover:text-ink">Finished before ({old.length})</summary>
            <ul aria-label="Finished before" className="rows mt-1">
              {rows(old)}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

function Point({ p, all, live, off, change }: { p: ChecklistPoint; all: ChecklistPoint[]; live: boolean; off: boolean; change: Change }) {
  const who = useWho();
  const [writing, setWriting] = useState<"words" | "comment" | null>(null);
  const [was, setWas] = useState("");
  const out = p.state === "out";
  const begin = (what: "words" | "comment") => {
    setWas(p.text);
    setWriting(what);
  };
  const state = (to: "todo" | "done" | "out") => void change({ do: "state", id: p.id, state: to });
  const at = all.indexOf(p);
  const move = (by: -1 | 1) => void change({ do: "move", id: p.id, before: moveTo(all, at, by) });
  const mark = markText(p, live, who);
  return (
    <li className="group pr-2! pl-3! py-1" aria-current={p.state === "doing" ? "step" : undefined}>
      <div className="flex items-start gap-2.5">
        {/* A finger needs more room than the box itself. */}
        <label className="flex min-h-8 shrink-0 items-center pointer-coarse:min-h-10 pointer-coarse:min-w-8">
          <input type="checkbox" checked={p.state === "done"} disabled={off} aria-label={`${p.text}: done`} onChange={(e) => state(e.target.checked ? "done" : "todo")} />
        </label>
        {writing === "words" ? (
          <Field label="Words of this point" start={p.text} yes="Save" most={500} off={off} onClose={() => setWriting(null)} onSave={(text) => change({ do: "reword", id: p.id, text, was })} />
        ) : (
          <p className={`min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere] pointer-coarse:py-2.5 ${out ? "text-quiet line-through" : p.state === "done" ? "text-quiet" : ""}`}>{p.text}</p>
        )}
        {writing !== "words" && (
          <>
            {(p.state === "doing" || out || p.lines > 0) && (
              <span className={`flex min-h-8 shrink-0 items-center text-sm pointer-coarse:min-h-10 ${p.state === "doing" && live ? "text-good" : "text-quiet"}`}>{p.state === "doing" ? (live ? "Now" : "Begun") : out ? "Left out" : `${p.lines} ${p.lines === 1 ? "line" : "lines"}`}</span>
            )}
            <IconButton icon="comment" label={`Comment on ${p.text}`} disabled={off} className="group-focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0" onClick={() => begin("comment")} />
            <Menu
              label={`More for ${p.text}`}
              disabled={off}
              className="size-8! pointer-coarse:size-10!"
              items={[
                { text: "Change the words", onPick: () => begin("words") },
                ...(at > 0 ? [{ text: "Move up", onPick: () => move(-1) }] : []),
                ...(at !== -1 && at < all.length - 1 ? [{ text: "Move down", onPick: () => move(1) }] : []),
                out ? { text: "Take it back in", onPick: () => state("todo") } : { text: "Leave it out", onPick: () => state("out") },
                { text: "Delete", tone: "bad" as const, onPick: () => void change({ do: "delete", id: p.id }) },
              ]}
            />
          </>
        )}
      </div>
      {(p.notes.length > 0 || mark || writing === "comment") && (
        <div className="flex flex-col gap-1.5 pb-1.5 pl-[26px] text-sm">
          {p.notes.map((n) => (
            <p key={n.id} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              <span className="text-quiet">{n.by === "you" ? "You: " : `${who}: `}</span>
              {n.text}
            </p>
          ))}
          {mark && <p className="text-xs text-quiet">{mark}</p>}
          {writing === "comment" && <Field label={`Comment on ${p.text}`} start="" yes="Comment" most={4000} off={off} onClose={() => setWriting(null)} onSave={(text, key) => change({ do: "comment", id: p.id, key, text })} />}
        </div>
      )}
    </li>
  );
}

function Field({ label, start, yes, most, off, onClose, onSave }: { label: string; start: string; yes: string; most: number; off: boolean; onClose: () => void; onSave: (text: string, key: string) => Promise<boolean> }) {
  const [text, setText] = useState(start);
  const [key] = useState(() => crypto.randomUUID());
  const save = () => {
    if (text.trim() !== "" && !off) void onSave(text, key).then((went) => went && onClose());
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter" && !e.shiftKey) save();
    else return;
    e.preventDefault();
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 pb-1">
      <textarea aria-label={label} autoFocus rows={2} maxLength={most} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} className="field w-full resize-y" />
      <div className="flex justify-end gap-2">
        <Button look="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={off || text.trim() === ""} onClick={save}>
          {yes}
        </Button>
      </div>
    </div>
  );
}

/** Under the steps of Auto: the points are a list of their own, so here is only how far they are. */
export function ChecklistLine({ view, open }: { view: ChecklistView | null; open: () => void }) {
  if (!view || view.total === 0) return null;
  const now = view.points.find((p) => p.state === "doing" && !p.old);
  return (
    <button type="button" onClick={open} className="-mx-2 flex min-h-8 items-baseline gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hover pointer-coarse:min-h-10">
      <span className="shrink-0">Checklist</span>
      <span className="min-w-0 flex-1 truncate text-quiet">{now?.text}</span>
      <span className="shrink-0 text-quiet tabular-nums">
        {view.done} of {view.total}
      </span>
    </button>
  );
}
