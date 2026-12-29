import { useState } from "react";
import type { ToolServer } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { timeText } from "../../logic/automations.ts";
import { chatHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, Switch } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAnswer } from "../hooks.ts";
import { Row } from "../settings/bits.tsx";

/** One tool server: on or off, does it work, and what can be done with it. */
export function ToolRow({ client, tool, needs, repoNames, from, onEdit }: { client: WsClient; tool: ToolServer; /** Values nobody filled in yet. */ needs: readonly string[]; repoNames: string[]; /** The plugin it came with. */ from: string | null; onEdit: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [open, setOpen] = useState(false);
  const run = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    await work().catch((err: unknown) => setError(plainError(err)));
    setBusy(null);
  };
  const tryIt = () => void run("Trying it…", () => client.request("tools.test", { id: tool.id }));
  const where = tool.repos === null ? "Every repo" : repoNames.length === 0 ? "No repo" : repoNames.join(", ");
  const state = busy ?? (needs.length > 0 ? `Needs ${needs.join(" and ")}` : null) ?? (tool.tested === null ? "Not tried yet" : tool.tested.message);
  return (
    <Row
      title={tool.name}
      about={
        <>
          {tool.about && <p>{tool.about}</p>}
          <p>
            {from !== null && `From ${from} · `}
            {where} · <span className={(needs.length > 0 || tool.tested?.ok === false) && !busy ? "text-ask" : ""}>{state}</span>
          </p>
        </>
      }
      below={
        <>
          <ErrorText>{error}</ErrorText>
          <details className="pt-1 text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary className="w-fit cursor-pointer text-quiet hover:text-ink">Tools and last uses</summary>
            {open && <Inside client={client} tool={tool} busy={busy !== null} onTry={tryIt} />}
          </details>
          {removing && (
            <Confirm title={`Remove ${tool.name}?`} yes="Remove" work={() => client.request("tools.remove", { id: tool.id })} onClose={() => setRemoving(false)}>
              Agents can no longer use it, and its keys are removed from this computer.
            </Confirm>
          )}
        </>
      }
    >
      {needs.length > 0 ? (
        <Button aria-label={`Fill in what ${tool.name} needs`} onClick={onEdit}>
          Fill in
        </Button>
      ) : (
        <Switch on={tool.on} label={`Use ${tool.name} in chats`} disabled={busy !== null} onChange={(on) => void run("Saving…", () => client.request("tools.turn", { id: tool.id, on }))} />
      )}
      <Menu
        label={`More for ${tool.name}`}
        items={[
          { text: "Change", onPick: onEdit },
          { text: "Try it now", onPick: tryIt },
          { text: "Remove", tone: "bad", onPick: () => setRemoving(true) },
        ]}
      />
    </Row>
  );
}

const STATE = { worked: "Worked", failed: "Failed", running: "Running", stopped: "Stopped" } as const;

/** What one server has, whether it answers, and how it went in the chats. */
function Inside({ client, tool, busy, onTry }: { client: WsClient; tool: ToolServer; busy: boolean; onTry: () => void }) {
  const { data, error } = useAnswer(client, "tools.calls", { id: tool.id }, ["tools"]);
  const { tested } = tool;
  return (
    <div className="flex flex-col gap-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="min-w-0 [overflow-wrap:anywhere]">
          {tested === null ? "It was not tried yet, so its tools are not known." : <><span className={tested.ok ? "text-good" : "text-bad"}>{tested.ok ? "Works" : "Does not work"}</span> <span className="text-quiet">tried {timeText(tested.at).replace(/^(Today|Yesterday)/, (d) => d.toLowerCase())}</span></>}
        </p>
        <Button disabled={busy} onClick={onTry}>{busy ? "Trying it…" : tested === null ? "Try it now" : "Try again"}</Button>
      </div>
      {tested !== null && tested.tools.length > 0 && (
        <section aria-label={`Tools of ${tool.name}`}>
          <h3 className="pb-1 font-medium">{tested.tools.length} {tested.tools.length === 1 ? "tool" : "tools"}{!tested.ok && <span className="font-normal text-quiet"> when it last worked</span>}</h3>
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {tested.tools.map((t) => (
              <li key={t.name} className="px-3 py-1.5 [overflow-wrap:anywhere]">
                <span className="font-mono text-xs">{t.name}</span>
                {t.about && <p className="text-quiet">{t.about}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label={`Last uses of ${tool.name}`}>
        <h3 className="pb-1 font-medium">
          Used in chats
          {data && data.calls.length > 0 && <span className="font-normal text-quiet"> {data.worked} worked, {data.failed} failed</span>}
        </h3>
        <ErrorText>{error}</ErrorText>
        {!data && !error && <p className="text-quiet">Loading…</p>}
        {data?.calls.length === 0 && <p className="text-quiet">Not used in a chat yet.</p>}
        {data && data.calls.length > 0 && (
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {data.calls.map((c) => (
              <li key={c.id} className="px-3 py-1.5">
                <p className="flex flex-wrap items-baseline gap-x-3">
                  <span className={c.state === "worked" ? "text-good" : c.state === "failed" ? "text-bad" : "text-quiet"}>{STATE[c.state]}</span>
                  <span className="font-mono text-xs [overflow-wrap:anywhere]">{c.tool}</span>
                  <a href={chatHref(c.threadId)} className="min-w-0 truncate text-quiet hover:text-ink">{c.chat}</a>
                  <span className="ml-auto text-xs text-quiet">{timeText(c.at)}</span>
                </p>
                {c.problem && <p className="line-clamp-4 text-quiet [overflow-wrap:anywhere]">{c.problem}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
