import { useRef, useState, type FormEvent } from "react";
import { openQuestion } from "../../../../shared/openQuestion.ts";
import type { Desk } from "../../logic/desk.ts";
import { plainError } from "../../logic/errors.ts";
import { mention } from "../../logic/mention.ts";
import { looksOnly, MODE_NAMES } from "../../../../shared/modes.ts";
import { isActive } from "../../logic/timeline.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { useConnection } from "../hooks.ts";

export interface Lines {
  from: number;
  to: number;
}
export const linesText = ({ from, to }: Lines): string => (from === to ? `line ${from}` : `lines ${from}–${to}`);

/** Claude reads the file from the disk, so it has to be there as the user sees it. False = it could not be saved; the editor says why. */
export async function savedFor(desk: Desk, path: string): Promise<boolean> {
  const unsaved = () => desk.getState().docs.get(path)?.unsaved ?? false;
  if (unsaved()) await desk.save(path);
  return !unsaved();
}

/** Tell Claude what to do with marked lines, without leaving the file. */
export function ChangeThis({ client, data, desk, path, lines, done, toChat, onClose }: { client: WsClient; data: ThreadData; desk: Desk; path: string; lines: Lines | null; done: (words: string) => void; toChat: () => void; onClose: () => void }) {
  const who = useWho();
  const { thread, runs, items } = data;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commandId] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const connected = useConnection(client) === "open";
  const working = runs.some(isActive);
  const onlyLooks = looksOnly(thread.mode);
  const asked = openQuestion(items) !== null;
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (sending.current || text.trim() === "" || !connected || asked) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!(await savedFor(desk, path))) return setError(`The file could not be saved, so ${who} would not see what you see. Close this and look at the file.`);
      if (onlyLooks) await client.request("thread.set", { threadId: thread.id, mode: "auto", agent: thread.agentType });
      await client.request("thread.send", { commandId, threadId: thread.id, text: `${mention(path, lines ?? undefined)} ${text.trim()}` });
      done(working ? `Sent. ${who} gets it after the answer it is working on.` : `Sent. What ${who} changes shows here as it happens.`);
    } catch (err) {
      setError(plainError(err));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog title="Change this" onClose={onClose}>
      <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3 p-4">
        <p className="font-mono text-sm text-quiet [overflow-wrap:anywhere]">
          {path}
          {lines && `, ${linesText(lines)}`}
        </p>
        {asked ? (
          <>
            <p>{who} asked you something and waits. Answer that first, so this is not taken for the answer.</p>
            <div className="flex justify-end">
              <Button look="main" autoFocus onClick={toChat}>
                Show the question
              </Button>
            </div>
          </>
        ) : (
          <>
            <textarea
              autoFocus
              rows={3}
              aria-label={`What should ${who} change here?`}
              placeholder={`What should ${who} change here?`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void send();
              }}
              className="field field-sizing-content max-h-[40vh] min-h-20 resize-none"
            />
            {onlyLooks && <p className="text-sm text-quiet">This chat is in {MODE_NAMES[thread.mode!]}, where no files change. Sending this puts it into Auto.</p>}
            <ErrorText>{error}</ErrorText>
            <div className="flex justify-end gap-2">
              <Button look="quiet" onClick={onClose}>
                Cancel
              </Button>
              <Button look="main" type="submit" disabled={busy || text.trim() === "" || !connected}>
                {busy ? "Sending…" : `Send to ${who}`}
              </Button>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}
