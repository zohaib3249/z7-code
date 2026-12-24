import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMode } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { MODES } from "../../logic/newChat.ts";
import { chatHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { goTo, useAnswer } from "../hooks.ts";
import { AREA } from "./frame.tsx";

/** A first message to an agent, in a chat on a new branch. `agent` may be one that is not saved yet. */
export function TryDialog({ client, projectId, repo, agent, title, note, onClose }: { client: WsClient; projectId: string; repo: string; agent: string; title: string; note?: string; onClose: () => void }) {
  const start = useAnswer(client, "settings.get", {}, []).data?.settings.startMode;
  const [mode, setMode] = useState<ChatMode | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The same message sent again is the same chat. */
  const sent = useRef({ key: "", commandId: "" });
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const picked = mode ?? start ?? "auto";
  const go = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || text.trim() === "") return;
    const key = `${picked}|${text}`;
    if (sent.current.key !== key) sent.current = { key, commandId: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    try {
      const { threadId } = await client.request("chat.start", { commandId: sent.current.commandId, projectId, mode: picked, agent, from: { here: true }, text, attachments: [] });
      goTo(chatHref(threadId));
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Try ${title}`} onClose={onClose}>
      <form onSubmit={go} className="flex flex-col gap-3 p-4">
        <textarea
          ref={box}
          aria-label="First message"
          rows={4}
          value={text}
          placeholder="Give it something to do"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void go();
          }}
          className={`${AREA} bg-page`}
        />
        <p className="text-sm text-quiet">
          Starts a chat in {repo}, on a new branch with its own copy. {note}
        </p>
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Mode" className="text-sm" value={picked} onPick={setMode} options={MODES.map((m) => ({ value: m.id, label: m.label, note: m.about }))} />
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={busy || text.trim() === ""}>
            {busy ? "Starting…" : "Start the chat"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
