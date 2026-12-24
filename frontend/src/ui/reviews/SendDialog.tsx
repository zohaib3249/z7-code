import { useEffect, useState } from "react";
import type { CodePlace, PullChanges } from "../../../../shared/protocol.ts";
import { many } from "../../logic/pull.ts";
import { placeWords } from "../../logic/reviews.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { AREA } from "./LineCards.tsx";
import type { PullLook } from "./pullLook.ts";

export type Choice = "comment" | "changes" | "approve";
export interface ToSend {
  id: string;
  path: string;
  /** Null = its lines are gone, so it can't go out. */
  place: CodePlace | null;
  text: string;
  by: string;
}
const CHOICES: { id: Choice; title: string; about: string }[] = [
  { id: "comment", title: "Only comment", about: "Says neither yes nor no." },
  { id: "changes", title: "Ask for changes", about: "It should not be merged before something is changed." },
  { id: "approve", title: "Approve", about: "It can be merged." },
];

/** What goes to GitHub, all together and in the user's name. */
export function SendDialog({ look, author, own, all, without, setWithout, text, setText, busy, error, onSend, onClose }: { look: PullLook; author: string; own: boolean; all: readonly ToSend[]; without: readonly string[]; setWithout: (ids: string[]) => void; text: string; setText: (text: string) => void; busy: boolean; error: string | null; onSend: (choice: Choice) => void; onClose: () => void }) {
  const [choice, setChoice] = useState<Choice>("comment");
  // What went wrong the last time it was open is over.
  const [tried, setTried] = useState(false);
  const n = all.filter((c) => c.place && !without.includes(c.id)).length;
  // It may be refused because something new was pushed; then that is said with a way to it.
  const { again, newer, showNewer } = look;
  useEffect(() => {
    if (error) again();
  }, [error, again]);
  const empty = choice !== "approve" && n === 0 && text.trim() === "";
  return (
    <Dialog title="Send your answer" onClose={onClose}>
      <div className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto p-4">
        {all.length > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="pb-1.5 text-sm font-medium text-quiet">Comments on lines</legend>
            {all.map((c) => (
              <label key={c.id} className={`flex gap-3 ${c.place ? "cursor-pointer" : ""}`}>
                <input type="checkbox" disabled={!c.place || busy} checked={c.place !== null && !without.includes(c.id)} onChange={(e) => setWithout(e.target.checked ? without.filter((id) => id !== c.id) : [...without, c.id])} className="mt-1 shrink-0" />
                <span className="flex min-w-0 flex-col">
                  <span className="line-clamp-3 whitespace-pre-line [overflow-wrap:anywhere]">{c.text}</span>
                  <span className="text-xs text-quiet [overflow-wrap:anywhere]">
                    {c.by}, on <span className="font-mono">{c.path}</span>
                    {c.place ? `, ${placeWords(c.place)}` : ". Its lines are gone, so it can’t be sent. Put its words below if they still count."}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-quiet">What you write to {own ? "the others" : author}</span>
          <textarea rows={3} value={text} disabled={busy} placeholder={n > 0 && choice !== "approve" ? "If you leave this empty, it says: Please see the comments." : "Can stay empty"} onChange={(e) => setText(e.target.value)} className={AREA} />
        </label>
        {own ? (
          <p className="text-sm text-quiet">You made this pull request. GitHub lets nobody approve or refuse their own, so this goes out as comments.</p>
        ) : (
          <fieldset className="flex flex-col gap-1">
            <legend className="pb-1.5 text-sm font-medium text-quiet">Your answer</legend>
            {CHOICES.map((c) => (
              <label key={c.id} className="flex min-h-8 cursor-pointer items-start gap-3">
                <input type="radio" name="answer" disabled={busy} checked={choice === c.id} onChange={() => setChoice(c.id)} className="mt-1 shrink-0" />
                <span>
                  {c.title} <span className="block text-sm text-quiet sm:inline sm:pl-1">{c.about}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
      </div>
      <footer className="flex flex-col gap-2.5 border-t border-line p-4">
        {newer ? <p className="text-sm text-ask">{pushed(newer, author)} What you wrote is kept. Look at the newest changes before you send it.</p> : <ErrorText>{tried ? error : null}</ErrorText>}
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-[1_1_180px] text-sm text-quiet">{newer ? "" : empty ? "Write something, or tick a comment." : `Shows on GitHub in your name${n > 0 ? `, with ${many(n, "comment")}` : ""}.`}</p>
          <Button look="quiet" onClick={onClose}>
            Cancel
          </Button>
          {newer ? (
            <Button
              look="main"
              onClick={() => {
                showNewer();
                onClose();
              }}
            >
              Show the newest changes
            </Button>
          ) : (
            <Button look="main" disabled={busy || empty} onClick={() => (setTried(true), onSend(own ? "comment" : choice))}>
              {busy ? "Sending…" : "Send to GitHub"}
            </Button>
          )}
        </div>
      </footer>
    </Dialog>
  );
}

const pushed = (newer: PullChanges, author: string) => `${newer.headBy ?? author} pushed something new since you opened this.`;

/** Below the changes, always in sight: what was not sent yet, and the way to send it. */
export function SendBar({ look, author, words, good = false, off, onOpen }: { look: PullLook; author: string; words: string; good?: boolean; off: boolean; onOpen: () => void }) {
  const { newer, showNewer } = look;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className={`flex-[1_1_220px] text-sm ${newer ? "text-ask" : good ? "text-good" : "text-quiet"}`}>
        {newer ? `${pushed(newer, author)} What you wrote is kept.` : words}
      </p>
      <Button look="main" disabled={!newer && off} onClick={newer ? showNewer : onOpen}>
        {newer ? "Show the newest changes" : "Send your answer"}
      </Button>
    </div>
  );
}

export const notSent = (n: number) => (n > 0 ? `${many(n, "comment")} not sent yet. Nobody sees ${n === 1 ? "it" : "them"} before you send your answer.` : "Nothing goes to GitHub until you send it.");
