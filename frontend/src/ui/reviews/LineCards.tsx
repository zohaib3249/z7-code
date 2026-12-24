import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { PullDraft, PullRemark } from "../../../../shared/protocol.ts";
import { timeText } from "../../logic/automations.ts";
import { placeWords } from "../../logic/reviews.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import type { ReviewComment } from "./FileChanges.tsx";
import { Said } from "./parts.tsx";
import type { PullLook } from "./pullLook.ts";

const CARD = "flex flex-col gap-1.5 rounded-lg border border-line bg-card px-3 py-2.5 text-ink";
export const AREA = "field field-sizing-content max-h-60 min-h-16 w-full resize-none";

/** Escape leaves, Cmd or Ctrl with Enter keeps it. */
export const keysFor = (leave: () => void, go: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Escape") leave();
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go();
};

const Who = ({ name, tone = "text-ink", children }: { name: string; tone?: string; children?: ReactNode }) => (
  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
    <span className={`font-medium ${tone}`}>{name}</span>
    <span className="text-quiet">{children}</span>
  </p>
);

/** Other words for a comment that was not sent. */
function Words({ text, save, onDone }: { text: string; save: (text: string) => Promise<unknown>; onDone: () => void }) {
  const [now, setNow] = useState(text);
  const action = useAction({ again: true });
  const off = now.trim() === "" || action.phase !== "ready";
  const go = () => {
    if (!off) void action.run(async () => (await save(now), onDone()));
  };
  return (
    <>
      <textarea aria-label="Comment" autoFocus onFocus={(e) => e.target.setSelectionRange(now.length, now.length)} rows={2} value={now} onChange={(e) => setNow(e.target.value)} onKeyDown={keysFor(onDone, go)} className={AREA} />
      <ErrorText>{action.error}</ErrorText>
      <div className="flex justify-end gap-1.5">
        <Button look="quiet" onClick={onDone}>
          Cancel
        </Button>
        <Button look="main" disabled={off} onClick={go}>
          Save
        </Button>
      </div>
    </>
  );
}

/** A comment of the user that nobody else sees yet. */
export function DraftCard({ look, draft, closed }: { look: PullLook; draft: PullDraft; /** Merged or closed: it can't go out any more. */ closed: boolean }) {
  const { client, key, shown } = look;
  const [editing, setEditing] = useState(false);
  const remove = useAction();
  const send = useOnce();
  const headSha = shown!.headSha;
  const moved = draft.place !== null && (draft.place.line !== draft.was.line || draft.place.side !== draft.was.side);
  const off = send.busy || remove.phase !== "ready";
  return (
    <div className={CARD}>
      <Who name="You" tone="text-ask">
        Not sent yet{moved && `. The lines moved: it was ${placeWords(draft.was)}`}
      </Who>
      {editing ? (
        <Words text={draft.text} save={(text) => client.request("reviews.write", { key, headSha, id: draft.id, path: draft.path, place: draft.was, text })} onDone={() => setEditing(false)} />
      ) : (
        <>
          <Said>{draft.text}</Said>
          <div className="-ml-2 flex flex-wrap gap-0.5">
            <Button look="quiet" className="px-2!" disabled={off} onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button look="quiet" className="px-2!" disabled={off} onClick={() => void remove.run(() => client.request("reviews.remove", { key, id: draft.id }))}>
              Delete
            </Button>
            {draft.place && !closed && (
              <Button
                look="quiet"
                className="px-2!"
                disabled={off}
                onClick={() =>
                  send.run(async (commandId) => {
                    await client.request("reviews.sendOne", { key, headSha, id: draft.id, commandId });
                    look.readRemarks();
                  })
                }
              >
                {send.busy ? "Sending…" : "Send only this now"}
              </Button>
            )}
          </div>
          <ErrorText>{send.error ?? remove.error}</ErrorText>
        </>
      )}
    </div>
  );
}

/** What the Reviewer found here. The tick says if it goes out with the answer. */
export function FoundCard({ look, review, comment, sent, onSend, asked }: { look: PullLook; review: string; comment: ReviewComment; sent: boolean; onSend: (on: boolean) => void; asked: boolean }) {
  const [editing, setEditing] = useState(false);
  const lost = look.found[comment.id] === null;
  return (
    <div className={CARD}>
      <Who name="The Reviewer" tone="text-accent">
        {lost ? "This line is gone, so it can’t be sent" : "Not sent yet"}
      </Who>
      {editing ? (
        <Words text={comment.text} save={(text) => look.client.request("reviews.reword", { id: review, commentId: comment.id, text })} onDone={() => setEditing(false)} />
      ) : (
        <>
          <Said className={sent && !lost ? "text-base" : "text-base text-quiet"}>{comment.text}</Said>
          {asked && <p className="text-sm text-good">The agent was asked to fix this.</p>}
          <div className="flex flex-wrap items-center gap-x-3">
            {!lost && (
              <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" checked={sent} onChange={(e) => onSend(e.target.checked)} />
                Send it with my answer
              </label>
            )}
            <Button look="quiet" className="px-2!" onClick={() => setEditing(true)}>
              Edit
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** What stands on GitHub, with the answers to it. */
export function RemarkCard({ look, talk }: { look: PullLook; talk: readonly PullRemark[] }) {
  const first = talk[0]!;
  const [open, setOpen] = useState(false);
  const [text, setText, forget] = useKept(`remark:${look.key}:${first.id}`, "");
  const send = useOnce();
  const go = () => {
    if (text.trim() === "" || send.busy) return;
    send.run(async (commandId) => {
      await look.client.request("reviews.reply", { key: look.key, to: first.id, text, commandId });
      setText("");
      forget();
      setOpen(false);
      look.readRemarks();
    });
  };
  return (
    <div className={CARD}>
      {talk.map((c) => (
        <div key={c.id} className="flex flex-col gap-0.5 not-first:border-t not-first:border-line not-first:pt-2">
          <Who name={c.mine ? "You" : c.author}>
            <a href={/^https?:/.test(c.url) ? c.url : undefined} target="_blank" rel="noopener noreferrer" className="hover:underline">
              {timeText(c.at)}, on GitHub
            </a>
          </Who>
          <Said>{c.text}</Said>
        </div>
      ))}
      {open || text !== "" ? (
        <>
          <textarea
            aria-label={`Answer to ${first.author}`}
            autoFocus={open}
            rows={2}
            value={text}
            placeholder="Your answer"
            onChange={(e) => {
              send.fresh();
              setText(e.target.value);
            }}
            onKeyDown={keysFor(() => setOpen(false), go)}
            className={AREA}
          />
          <ErrorText>{send.error}</ErrorText>
          <div className="flex justify-end gap-1.5">
            <Button
              look="quiet"
              onClick={() => {
                setText("");
                setOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button look="main" disabled={text.trim() === "" || send.busy} onClick={go}>
              {send.busy ? "Sending…" : "Send the answer"}
            </Button>
          </div>
        </>
      ) : (
        <Button look="quiet" className="-ml-2 self-start px-2!" onClick={() => setOpen(true)}>
          Answer
        </Button>
      )}
    </div>
  );
}
