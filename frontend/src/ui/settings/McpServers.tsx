import { useState } from "react";
import type { Added } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAnswer, useShell } from "../hooks.ts";
import { ToolRow } from "../skills/ToolRow.tsx";
import { Row, Section } from "./bits.tsx";
import { FoundSection, SaidNow } from "./Plugins.tsx";
import { ToolDialog } from "./ToolDialog.tsx";

/** `adding` = the dialog of the button at the top. */
export function McpSection({ client, adding, onAdding }: { client: WsClient; adding: boolean; onAdding: (open: boolean) => void }) {
  const plugins = useAnswer(client, "plugins.list", {}, ["agents", "tools"]).data;
  const { data, error } = useAnswer(client, "tools.list", {}, ["tools", "settings"]);
  const projects = useShell(client).data?.projects ?? [];
  const [open, setOpen] = useState<{ id: string } | { name: string; about: string } | null>(null);
  const [said, setSaid] = useState<Added | null>(null);
  const servers = data?.servers ?? [];
  const editing = open && "id" in open ? servers.find((s) => s.id === open.id) : undefined;
  const needsOf = (id: string) => data?.needs[id] ?? [];
  const added = (now: Added) => {
    const [id] = now.fill;
    // It is asked for right away, so there is nothing to say about it.
    setSaid(id === undefined ? now : null);
    if (id !== undefined) setOpen({ id });
  };
  return (
    <>
      <SaidNow said={said} />
      <ErrorText>{error}</ErrorText>
      <Section title="MCP servers you added">
        {servers.map((s) => (
          <ToolRow key={s.id} client={client} tool={s} needs={needsOf(s.id)} from={plugins?.plugins.find((p) => p.id === s.plugin)?.title ?? null} repoNames={projects.filter((p) => s.repos?.includes(p.id)).map((p) => p.title)} onEdit={() => setOpen({ id: s.id })} />
        ))}
        {servers.length === 0 && <Row title={data ? "None yet" : "Loading…"} about={data && "Paste what the instructions of the server say, or fill it in by hand."}>{data && <Button onClick={() => onAdding(true)}>Add</Button>}</Row>}
      </Section>
      {data && data.notSetUp.length > 0 && (
        <Section title="In your team’s list" about="Not set up on this computer yet.">
          {data.notSetUp.map((t) => (
            <Row key={t.name} title={t.name} about={t.about}>
              <Button aria-label={`Set up ${t.name}`} onClick={() => setOpen(t)}>
                Set up
              </Button>
            </Row>
          ))}
        </Section>
      )}
      <FoundSection client={client} found={plugins?.found ?? []} kind="tool" onSaid={added} />
      {adding && <ToolDialog client={client} tool={null} projects={projects} onClose={() => onAdding(false)} />}
      {open && "name" in open && <ToolDialog client={client} tool={null} start={open} projects={projects} onClose={() => setOpen(null)} />}
      {editing && <ToolDialog key={editing.id} client={client} tool={editing} needs={needsOf(editing.id)} projects={projects} onClose={() => setOpen(null)} />}
    </>
  );
}
