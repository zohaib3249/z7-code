import type { DbConnection } from "../../../../shared/database.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";

export function RemoveDialog({ client, connection, onDone, onClose }: { client: WsClient; connection: DbConnection; onDone: () => void; onClose: () => void }) {
  return (
    <Confirm title={`Remove ${connection.fields.name}?`} yes="Remove" work={() => client.request("db.remove", { id: connection.id })} then={onDone} onClose={onClose}>
      This app forgets how to reach it{connection.hasPassword ? ", also the password" : ""}. Nothing changes in the database itself.
    </Confirm>
  );
}
