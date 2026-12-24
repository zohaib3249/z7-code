import { useState } from "react";
import type { ChatFrom } from "../../../../shared/protocol.ts";
import type { Choice } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { BranchPick, useBranches } from "../BranchPick.tsx";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { useAction, useConnection } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** A repo for a chat that has none, or one more. `wanted` = the one Claude asked for, by its name. */
export function ConnectDialog({ client, threadId, repos, wanted, first, waits, onDone, onClose }: { client: WsClient; threadId: string; repos: readonly Choice[]; wanted: string | null; /** The chat has none yet. */ first: boolean; /** Claude is answering, and that is not disturbed. */ waits: boolean; /** `chat` = the one that works there. */ onDone: (chat: string) => void; onClose: () => void }) {
  const [repo, setRepo] = useState(() => (wanted === null ? null : (repos.find((r) => r.label === wanted || r.label.split(", ")[0] === wanted.split("/").at(-1))?.value ?? null)));
  return (
    <Dialog title={first ? "Connect a repo" : "Add another repo"} onClose={onClose} className="w-[min(40rem,94vw)]!">
      <div className="flex flex-col gap-3 overflow-y-auto p-4">
        <p className="text-quiet">{first ? "From your next message on, Claude works there. What was said and added in this chat stays." : "It gets an agent of its own in this chat. You see its work under Agents, Changes and Pull requests."}</p>
        <Select aria-label="Repo" autoFocus={repo === null} value={repo ?? ""} options={repos} onPick={setRepo} className="max-w-full self-start" />
        {repo !== null && <Where key={repo} client={client} threadId={threadId} repo={repo} waits={waits} onDone={onDone} onClose={onClose} />}
      </div>
    </Dialog>
  );
}

function Where({ client, threadId, repo, waits, onDone, onClose }: { client: WsClient; threadId: string; repo: string; waits: boolean; onDone: (chat: string) => void; onClose: () => void }) {
  const branches = useBranches(client, repo);
  const [from, setFrom] = useState<ChatFrom>({ new: null });
  const connected = useConnection(client) === "open";
  const connect = useAction({ again: true });
  return (
    <>
      <BranchPick branches={branches} from={from} onFrom={setFrom} />
      <ErrorText>{connect.error}</ErrorText>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {waits && <span className="mr-auto text-sm text-quiet">Claude is answering. You can connect when it is done.</span>}
        <Button look="quiet" onClick={onClose}>
          Go back
        </Button>
        <Button look="main" disabled={waits || !connected || connect.phase !== "ready" || branches.list === null || branches.empty} onClick={() => void connect.run(async () => onDone((await client.request("chat.connect", { threadId, projectId: repo, from })).threadId))}>
          {connect.phase === "ready" ? "Connect" : "Connecting…"}
        </Button>
      </div>
    </>
  );
}
