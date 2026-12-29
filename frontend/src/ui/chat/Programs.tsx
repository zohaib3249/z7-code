import { useState } from "react";
import { type ChatProgram, PROGRAM_MINUTES, programLine } from "../../../../shared/later.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, IconButton, Menu, TextField } from "../bits.tsx";
import { useAction, useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { useWho } from "../../logic/who.ts";

/** Programs of this chat: what runs, and what is over until the next message. */
export function ProgramRows({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const rows = useAnswer(client, "programs.list", { threadId }, ["later"]).data?.rows ?? [];
  if (rows.length === 0) return null;
  return (
    <ul aria-label="Programs of this chat" className="flex flex-col rounded-md border border-line">
      {rows.map((p) => (
        <Row key={p.id} client={client} p={p} connected={connected} />
      ))}
    </ul>
  );
}

function Row({ client, p, connected }: { client: WsClient; p: ChatProgram; connected: boolean }) {
  const who = useWho();
  const [open, setOpen] = useState(false);
  const action = useAction({ again: true });
  const at = { threadId: p.threadId, id: p.id };
  const off = action.phase !== "ready" || !connected;
  const runs = p.state === "running";
  const longer = (minutes: number | null) => void action.run(() => client.request("programs.longer", { ...at, minutes }));
  return (
    <li className="border-line px-3 py-1 not-first:border-t">
      <div className="flex min-h-7 items-center gap-2">
        <Icon name="terminal" size={14} className={`shrink-0 ${runs ? "text-accent" : p.state === "failed" ? "text-bad" : "text-quiet"}`} />
        <button type="button" aria-expanded={open} title={p.command} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 flex-col text-left text-sm">
          <span className="[overflow-wrap:anywhere]">
            <span className="font-medium">{p.name}</span> {programLine(p, new Date())}
          </span>
          {!open && p.lines.length > 0 && <span className="truncate text-quiet">{p.lines.at(-1)}</span>}
        </button>
        {runs ? (
          <Button className="px-2.5!" disabled={off} onClick={() => void action.run(() => client.request("programs.stop", at))}>
            Stop
          </Button>
        ) : (
          <Button className="px-2.5!" disabled={off} onClick={() => void action.run(() => client.request("programs.again", at))}>
            Start again
          </Button>
        )}
        {runs && p.until !== null && (
          <Menu
            label="Let it run longer"
            disabled={off}
            items={[
              { text: "1 hour from now", onPick: () => longer(60) },
              { text: "8 hours from now", onPick: () => longer(8 * 60) },
              { text: "Until I stop it", onPick: () => longer(null) },
            ]}
          />
        )}
        {!runs && <IconButton icon="close" label="Take out of the list" disabled={off} onClick={() => void action.run(() => client.request("programs.forget", at))} />}
      </div>
      {open && (
        <div className="flex flex-col gap-1 pb-2 text-sm">
          <p className="text-quiet">
            <code className="[overflow-wrap:anywhere]">{p.command}</code>
            {p.folder !== "" && ` in ${p.folder}`}
          </p>
          {p.wakes.length > 0 && <p className="text-quiet">{who} goes on when {p.wakes.join(", or when ")}.</p>}
          {p.held.length > 0 && <p className="text-ask">It wanted to open {p.held.join(" and ")} on this computer. A program of a chat may not do that.</p>}
          {/* The end is what counts, so it is in view from the start. */}
          <div tabIndex={0} role="log" aria-label={`What ${p.name} wrote`} className="flex max-h-60 flex-col-reverse overflow-auto rounded-md bg-raised p-2">
            <pre className="font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{p.lines.length === 0 ? "It wrote nothing so far." : p.lines.join("\n")}</pre>
          </div>
        </div>
      )}
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}

const LONG = [
  { value: String(PROGRAM_MINUTES), label: "1 hour" },
  { value: "240", label: "4 hours" },
  { value: "480", label: "8 hours" },
  { value: "1440", label: "1 day" },
  { value: "none", label: "Until I stop it" },
] as const;

export function StartProgram({ client, threadId, onClose }: { client: WsClient; threadId: string; onClose: () => void }) {
  const [f, setForm] = useState<{ command: string; name: string; folder: string; long: (typeof LONG)[number]["value"] }>({ command: "", name: "", folder: "", long: "60" });
  const start = useOnce();
  const set = (patch: Partial<typeof f>) => setForm({ ...f, ...patch });
  return (
    <Dialog title="Start a program" onClose={onClose}>
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          start.run(async (commandId) => {
            await client.request("programs.start", { commandId, threadId, command: f.command, name: f.name, folder: f.folder, minutes: f.long === "none" ? null : Number(f.long) });
            onClose();
          });
        }}
      >
        <label className="flex flex-col gap-1">
          Command
          <TextField autoFocus value={f.command} onChange={(e) => set({ command: e.target.value })} placeholder="python import.py" spellCheck={false} autoCapitalize="off" className="font-mono" />
        </label>
        <label className="flex flex-col gap-1">
          Name, if you like
          <TextField value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="Import of the orders" />
        </label>
        <label className="flex flex-col gap-1">
          Folder in the repo
          <TextField value={f.folder} onChange={(e) => set({ folder: e.target.value })} placeholder="The top folder" spellCheck={false} autoCapitalize="off" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <span>Runs for at most</span>
          <Select aria-label="How long at most" value={f.long} options={LONG} onPick={(long) => set({ long })} />
        </div>
        <p className="text-sm text-quiet">It runs only while this computer is awake and Z7 Code is open. When you close Z7 Code, it is stopped.</p>
        <ErrorText>{start.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button type="button" look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" look="main" disabled={f.command.trim() === "" || start.busy}>
            Start
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
