import { visible } from "../../logic/tools.ts";
import { Button, Dialog } from "../bits.tsx";

/** Commits the user made in a repo before the chat would be sent too. */
export function GoAlong({ own, repo, base, send, onClose }: { own: readonly string[]; repo: string; /** They are on the user's copy of this branch, and another one builds on them. */ base?: string; send: () => void; onClose: () => void }) {
  return (
    <Dialog title={own.length === 1 ? "A commit of yours goes along" : `${own.length} commits of yours go along`} onClose={onClose}>
      <div className="flex flex-col gap-2 px-4 pt-4 [overflow-wrap:anywhere]">
        {base === undefined ? (
          <p>
            You made {own.length === 1 ? "it" : "them"} in {repo} before this chat, and {own.length === 1 ? "it is" : "they are"} not on GitHub yet. The work of this chat builds on {own.length === 1 ? "it" : "them"}.
          </p>
        ) : (
          <p>
            You made {own.length === 1 ? "it" : "them"} on {base} on this computer and never sent {own.length === 1 ? "it" : "them"}. This branch builds on {own.length === 1 ? "it" : "them"}, so {own.length === 1 ? "it becomes" : "they become"} part of the pull request.
          </p>
        )}
        <ul className="max-h-[40vh] overflow-y-auto text-quiet">
          {own.map((s, i) => (
            <li key={i}>{visible(s)}</li>
          ))}
        </ul>
      </div>
      <div className="flex justify-end gap-2 p-4">
        <Button look="quiet" onClick={onClose}>
          Send nothing
        </Button>
        <Button look="main" onClick={send}>
          Send all of it
        </Button>
      </div>
    </Dialog>
  );
}
