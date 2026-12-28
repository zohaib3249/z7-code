import { useState } from "react";
import type { RawEntry } from "../../../../shared/context.ts";
import { fits, ROLES, sizeText, type Shows } from "../../logic/rawContext.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Segments } from "../database/ConnectionForm.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";

const COLOR: Record<RawEntry["role"], string> = { system: "text-quiet", user: "text-accent", assistant: "text-good", tool: "text-ask" };
const NAME: Record<RawEntry["role"], string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool" };

/** All that the model of a chat has in view now, word for word. Only shown when it is turned on in Settings. */
export function RawDialog({ client, threadId, name, onClose }: { client: WsClient; threadId: string; name: string; onClose: () => void }) {
  const { data, error, refresh } = useAnswer(client, "thread.raw", { threadId }, []);
  const [shows, setShows] = useState<Shows>("all");
  const [words, setWords] = useState("");
  const all = data?.entries ?? [];
  const found = all.filter((e) => fits(e, shows, words));
  const isTool = (e: RawEntry) => e.id.startsWith("tool:");
  const tools = found.filter(isTool);
  const letters = found.reduce((n, e) => n + e.letters, 0);
  const row = (e: RawEntry) => <Entry key={e.id} client={client} threadId={threadId} e={e} />;
  return (
    <Dialog title="Raw context" onClose={onClose} className="h-[92dvh] w-[min(64rem,96vw)]!">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Segments label="Show" value={shows} all={ROLES} onPick={setShows} />
        <TextField aria-label="Find in it" placeholder="Find" value={words} onChange={(e) => setWords(e.target.value)} className="min-w-32 flex-1" />
        <Button onClick={refresh}>Refresh</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-6">
        <ErrorText>{error}</ErrorText>
        {!data && !error && <p className="text-quiet">Loading…</p>}
        {data && all.length === 0 && <p className="text-quiet">Nothing yet. Send a message first, then look again.</p>}
        {data && all.length > 0 && (
          <p className="pb-2 text-sm text-quiet">
            {data.from === "sent" ? `All that ${name} has in view now, oldest first.` : `What the app sent ${name} and what came back, oldest first. What ${name} adds itself, like its own instructions, is not known here.`} {found.length} parts, {sizeText(letters)}.
          </p>
        )}
        {all.length > 0 && found.length === 0 && <p className="text-quiet">Nothing here has these words. Longer parts are only searched at their beginning.</p>}
        <ul>
          {found.filter((e) => e.id.startsWith("prompt:")).map(row)}
          {tools.length > 0 && <Tools key={words === "" ? "tools" : "found"} open={words !== ""} tools={tools} row={row} />}
          {found.filter((e) => !isTool(e) && !e.id.startsWith("prompt:")).map(row)}
        </ul>
      </div>
    </Dialog>
  );
}

const Head = ({ open, onToggle, role, what, side }: { open: boolean; onToggle: () => void; role: RawEntry["role"]; what: string; side: string }) => (
  <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-2 rounded-sm py-1.5 text-left hover:bg-hover">
    <Icon name="down" size={12} className={`shrink-0 text-quiet transition-transform ${open ? "" : "-rotate-90"}`} />
    <span className={`w-18 shrink-0 text-xs font-medium ${COLOR[role]}`}>{NAME[role]}</span>
    <span className="min-w-0 flex-1 truncate font-medium">{what}</span>
    <span className="shrink-0 text-xs text-quiet tabular-nums">{side}</span>
  </button>
);

/** There are dozens of them, and they are all alike. */
function Tools({ tools, row, open: first }: { tools: RawEntry[]; row: (e: RawEntry) => React.ReactNode; open: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <li className="border-b border-line">
      <Head open={open} onToggle={() => setOpen(!open)} role="system" what={`Tools it can use: ${tools.length}`} side={sizeText(tools.reduce((n, t) => n + t.letters, 0))} />
      {open && <ul className="pl-5">{tools.map(row)}</ul>}
    </li>
  );
}

function Entry({ client, threadId, e }: { client: WsClient; threadId: string; e: RawEntry }) {
  const [open, setOpen] = useState(e.role === "user" || e.what === "Says");
  const [whole, setWhole] = useState<string | null>(null);
  const load = useOnce();
  const text = whole ?? e.text;
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role={e.role} what={e.what} side={sizeText(e.letters)} />
      {!open && <p className="truncate pb-1.5 pl-[6.5rem] text-sm text-quiet">{e.text.slice(0, 200) || "Empty"}</p>}
      {open && (
        <div className="pb-3 pl-5">
          <pre className={`rounded-md bg-raised px-3 py-2 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] ${e.bad ? "text-bad" : ""}`}>{text || "Empty"}</pre>
          {text.length < e.letters && (
            <Button look="quiet" disabled={load.busy} onClick={() => load.run(async () => setWhole((await client.request("thread.rawText", { threadId, id: e.id })).text))}>
              Show all of it, {sizeText(e.letters)}
            </Button>
          )}
          <ErrorText>{load.error}</ErrorText>
        </div>
      )}
    </li>
  );
}
