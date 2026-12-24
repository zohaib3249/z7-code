import { useState } from "react";
import type { RepoNote } from "../../../../shared/team.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";

/** What the next agent should know. After the merge it becomes part of the team's pages. */
export function Notes({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const { data, error, refresh } = useAnswer(client, "notes.list", { threadId }, ["automations"]);
  const [editing, setEditing] = useState<string | null>(null);
  const [fresh, setFresh] = useState(() => crypto.randomUUID());
  if (!data) return error ? <ErrorText>{error}</ErrorText> : null;
  const done = () => {
    setEditing(null);
    setFresh(crypto.randomUUID());
    refresh();
  };
  return (
    <section aria-label="Notes" className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 className="text-base font-medium">Notes for the next agent</h2>
        {editing !== fresh && (
          <Button look="quiet" className="-mr-3" disabled={!connected} onClick={() => setEditing(fresh)}>
            Add a note
          </Button>
        )}
      </div>
      {data.notes.length === 0 && editing === null && <p className="rows px-4 py-3 text-sm text-quiet">None. Agents write one when the next one would get something wrong without it. After the merge they can become part of the team's pages.</p>}
      <ul className={data.notes.length > 0 ? "rows" : ""}>
        {data.notes.map((n) => (
          <li key={n.id} className="py-2.5">
            {editing === n.id ? <Edit client={client} threadId={threadId} id={n.id} note={n} done={done} connected={connected} /> : <Row client={client} note={n} connected={connected} edit={() => setEditing(n.id)} refresh={refresh} />}
          </li>
        ))}
      </ul>
      {editing === fresh && <Edit client={client} threadId={threadId} id={fresh} note={null} done={done} connected={connected} />}
    </section>
  );
}

function Row({ client, note, connected, edit, refresh }: { client: WsClient; note: RepoNote; connected: boolean; edit: () => void; refresh: () => void }) {
  const remove = useAction();
  return (
    <div className="flex flex-col gap-1">
      <p className="text-base whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
      <div className="-ml-3 flex">
        <Button look="quiet" disabled={!connected} onClick={edit}>
          Edit
        </Button>
        <Button look="quiet" disabled={!connected || remove.phase !== "ready"} onClick={() => void remove.run(() => client.request("notes.remove", { id: note.id }).then(refresh))}>
          Remove
        </Button>
      </div>
      <ErrorText>{remove.error}</ErrorText>
    </div>
  );
}

function Edit({ client, threadId, id, note, done, connected }: { client: WsClient; threadId: string; id: string; note: RepoNote | null; done: () => void; connected: boolean }) {
  const [text, setText] = useState(note?.text ?? "");
  const save = useAction({ again: true });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(() => client.request("notes.save", { threadId, id, text }).then(done));
      }}
    >
      <textarea aria-label="Note" autoFocus value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} className="field field-sizing-content max-h-60 min-h-[60px] resize-none" />
      <ErrorText>{save.error}</ErrorText>
      <div className="flex gap-2">
        <Button look="main" type="submit" disabled={save.phase !== "ready" || !connected || text.trim() === ""}>
          Save
        </Button>
        <Button look="quiet" onClick={done}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
