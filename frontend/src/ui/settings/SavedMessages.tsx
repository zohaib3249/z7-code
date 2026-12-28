import { useState, type FormEvent } from "react";
import type { SavedMessage } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction } from "../hooks.ts";
import { Row, Section } from "./bits.tsx";

/** The list as it is now, not as this page has it: another tab may have changed it. */
async function change(client: WsClient, next: (now: SavedMessage[]) => SavedMessage[]): Promise<void> {
  const { settings } = await client.request("settings.get", {});
  await client.request("settings.update", { patch: { savedMessages: next(settings.savedMessages) } });
}

/** `old` = the one that is changed. Left out = a new one. */
export function SavedDialog({ client, old, text: given = "", onClose }: { client: WsClient; old?: SavedMessage; text?: string; onClose: () => void }) {
  const [name, setName] = useState(old?.name ?? "");
  const [text, setText] = useState(old?.text ?? given);
  const save = useAction({ again: true });
  const go = (e: FormEvent) => {
    e.preventDefault();
    void save.run(async () => {
      const mine = { name, text };
      await change(client, (now) => (old && now.some((m) => m.name === old.name) ? now.map((m) => (m.name === old.name ? mine : m)) : [...now, mine]));
      onClose();
    });
  };
  return (
    <Dialog title={old ? "Change saved message" : "Save message"} onClose={onClose}>
      <form onSubmit={go} className="flex flex-col gap-4 overflow-y-auto p-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm">Name</span>
          <TextField autoFocus autoComplete="off" maxLength={60} placeholder="Write tests" value={name} onChange={(e) => setName(e.target.value)} />
          <span className="text-sm text-quiet">In a message, type / and the first letters of this name.</span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm">Message</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} className="field min-h-24 field-sizing-content max-h-[40vh] resize-none" />
        </label>
        <ErrorText>{save.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={save.phase !== "ready" || name.trim() === "" || text.trim() === ""}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SavedMessagesSection({ client, saved }: { client: WsClient; saved: readonly SavedMessage[] }) {
  const [open, setOpen] = useState<SavedMessage | "new" | null>(null);
  const [gone, setGone] = useState<SavedMessage | null>(null);
  return (
    <Section title="Saved messages" about="Type / in a message to pick one.">
      {saved.map((m) => (
        <Row key={m.name} title={m.name} about={<p className="line-clamp-2">{m.text}</p>}>
          <span className="-mr-3 flex">
            <Button look="quiet" aria-label={`Change ${m.name}`} onClick={() => setOpen(m)}>
              Change
            </Button>
            <Button look="quiet" aria-label={`Remove ${m.name}`} onClick={() => setGone(m)}>
              Remove
            </Button>
          </span>
        </Row>
      ))}
      <Row title={saved.length === 0 ? "None yet" : "Add a message"} about={saved.length === 0 ? "You can also save one you sent: point at it in a chat." : undefined}>
        <Button onClick={() => setOpen("new")}>Add</Button>
      </Row>
      {open !== null && <SavedDialog client={client} {...(open === "new" ? {} : { old: open })} onClose={() => setOpen(null)} />}
      {gone && (
        <Confirm title="Remove this saved message?" yes="Remove" work={() => change(client, (now) => now.filter((m) => m.name !== gone.name))} onClose={() => setGone(null)}>
          “{gone.name}” is no longer offered in messages. Messages you already sent stay.
        </Confirm>
      )}
    </Section>
  );
}
