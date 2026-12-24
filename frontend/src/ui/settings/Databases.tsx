import { useState } from "react";
import type { DbConnection } from "../../../../shared/database.ts";
import { KINDS, MAYS, whereText } from "../../logic/database/form.ts";
import { deskNow } from "../../logic/database/now.ts";
import { lastFailure } from "../../logic/database/steps.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { RemoveDialog } from "../database/Remove.tsx";
import { PortLine } from "../database/State.tsx";
import { useAnswer } from "../hooks.ts";
import { later } from "../later.tsx";
import { Row, Section } from "./bits.tsx";

const ConnectionDialog = later(() => import("../database/ConnectionForm.tsx").then((m) => m.ConnectionDialog));

/** The connections of the page Databases. `open` = which one the form is open for, "new" for another. */
export function DatabasesSection({ client, open, onOpen }: { client: WsClient; open: string | null; onOpen: (id: string | null) => void }) {
  const { data, error, refresh } = useAnswer(client, "db.list", {}, ["databases"]);
  const [removing, setRemoving] = useState<DbConnection | null>(null);
  const changing = data?.connections.find((c) => c.id === open);
  return (
    <Section title="Databases" alone>
      {data?.connections.map((c) => (
        <Row
          key={c.id}
          title={c.fields.name}
          about={
            <>
              {KINDS[c.fields.kind]}, <span className={c.fields.stage === "prod" ? "text-ask" : ""}>{c.fields.stage}</span>, {MAYS[c.fields.may].toLowerCase()}. <span className="font-mono text-xs">{whereText(c.fields)}</span>
              {c.port !== null && <PortLine port={c.port} onCopied={() => {}} />}
              {lastFailure(c) && <span className="block text-bad [overflow-wrap:anywhere]">{lastFailure(c)}</span>}
            </>
          }
        >
          <Button look="quiet" aria-label={`Remove ${c.fields.name}`} onClick={() => setRemoving(c)}>
            Remove
          </Button>
          <Button look="quiet" aria-label={`Change ${c.fields.name}`} onClick={() => onOpen(c.id)}>
            Change
          </Button>
        </Row>
      ))}
      <Row title={data?.connections.length ? "Another database" : "Connect a database"} about="PostgreSQL, MySQL, SQL Server or SQLite, also one in Kubernetes. Agents can’t reach these." below={<ErrorText>{error}</ErrorText>}>
        <Button aria-label="Add a database" onClick={() => onOpen("new")}>
          Add
        </Button>
      </Row>
      {(open === "new" || changing) && <ConnectionDialog key={open} client={client} connection={changing ?? null} onClose={() => onOpen(null)} onSaved={() => (refresh(), onOpen(null))} />}
      {removing && <RemoveDialog client={client} connection={removing} onClose={() => setRemoving(null)} onDone={() => (deskNow.removed(removing.id), refresh())} />}
    </Section>
  );
}
