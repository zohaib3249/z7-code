import { useState } from "react";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import { placeWords } from "../../logic/reviews.ts";
import { Said } from "./parts.tsx";
import type { MarkedLines } from "./PullFiles.tsx";

/** A comment of the Reviewer, or one the user wrote and did not send. */
export interface ToFix {
  id: string;
  /** The user's own. */
  mine: boolean;
  where: string;
  text: string;
}

/** What the agent should change: some of the comments, and what the user adds. */
export function FixDialog({ client, at, id, headSha, branch, lines = null, firstWish = "", comments, asked, picked, onClose, onDone }: { client: WsClient; /** Which pull request. */ at: string; /** Its review, when there is one. */ id: string | null; headSha: string; branch: string; /** What the user marked. */ lines?: MarkedLines | null; firstWish?: string; comments: readonly ToFix[]; /** Those it was told already. */ asked: readonly string[]; picked: readonly string[]; onClose: () => void; onDone: (threadId: string) => void }) {
  const [chosen, setChosen] = useState(() => picked.filter((c) => !asked.includes(c)));
  const [wish, setWish, forget] = useKept(lines ? `fix:${at}:${lines.path}:${placeWords(lines.place)}` : `fix:${at}`, firstWish);
  const start = useOnce();
  const go = () =>
    start.run(async (commandId) => {
      const ids = (mine: boolean) => comments.filter((c) => c.mine === mine && chosen.includes(c.id)).map((c) => c.id);
      const { threadId } = await client.request("reviews.fix", { key: at, id, headSha, commentIds: ids(false), draftIds: ids(true), lines: lines && { path: lines.path, place: lines.place }, wish, commandId });
      forget();
      onDone(threadId);
    });
  return (
    <Dialog title={lines ? "Let the agent change this" : "Let the agent fix it"} onClose={onClose}>
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto p-4">
        {lines && (
          <div className="flex shrink-0 flex-col gap-1.5">
            <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">
              {lines.path}, {placeWords(lines.place)}
            </p>
            <pre className="max-h-40 overflow-auto rounded-md bg-raised p-2.5 font-mono text-sm">{lines.code}</pre>
          </div>
        )}
        {lines && comments.length > 0 && <p className="text-sm text-quiet">What else it should do:</p>}
        {comments.map((c) => (
          <label key={c.id} className="flex cursor-pointer gap-3">
            <input
              type="checkbox"
              checked={chosen.includes(c.id)}
              onChange={(e) => {
                start.fresh();
                setChosen(e.target.checked ? [...chosen, c.id] : chosen.filter((x) => x !== c.id));
              }}
              className="mt-1 size-4 shrink-0"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">
                {c.mine && <span className="font-sans">You, </span>}
                {c.where}
                {asked.includes(c.id) && <span className="font-sans text-good"> · already asked for</span>}
              </span>
              <Said className="text-base">{c.text}</Said>
            </span>
          </label>
        ))}
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">{comments.length > 0 && !lines ? "Something else to change" : "What should change?"}</span>
          <textarea
            rows={2}
            value={wish}
            autoFocus={lines !== null}
            placeholder="In your own words"
            onChange={(e) => {
              start.fresh();
              setWish(e.target.value);
            }}
            className="field field-sizing-content max-h-52 min-h-[64px] w-full resize-none"
          />
        </label>
      </div>
      <footer className="flex flex-col gap-2.5 border-t border-line p-4">
        <p className="text-sm text-quiet">
          An agent makes the changes in a chat on the branch <span className="font-mono [overflow-wrap:anywhere]">{branch}</span>. Nothing goes to GitHub until you send it.
        </p>
        <ErrorText>{start.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button look="main" disabled={start.busy || (wish.trim() === "" && (chosen.length === 0 || lines !== null))} onClick={go}>
            {start.busy ? "Starting…" : "Start"}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
