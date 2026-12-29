import { useState } from "react";
import type { ToolServer } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, Switch } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { Row } from "../settings/bits.tsx";

/** One tool server: on or off, does it work, and what can be done with it. */
export function ToolRow({ client, tool, needs, repoNames, from, onEdit }: { client: WsClient; tool: ToolServer; /** Values nobody filled in yet. */ needs: readonly string[]; repoNames: string[]; /** The plugin it came with. */ from: string | null; onEdit: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const run = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    await work().catch((err: unknown) => setError(plainError(err)));
    setBusy(null);
  };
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
          { text: "Try it now", onPick: () => void run("Trying it…", () => client.request("tools.test", { id: tool.id })) },
          { text: "Remove", tone: "bad", onPick: () => setRemoving(true) },
        ]}
      />
    </Row>
  );
}
