import { useState } from "react";
import type { BackupRow } from "../../../../shared/protocol.ts";
import { atWords, sizeWords } from "../../logic/backups.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Row, Section } from "./bits.tsx";

/** Copies of all chats and settings, and the way back to one. */
export function BackupsSection({ client }: { client: WsClient }) {
  const got = useAnswer(client, "backups.get", {}, ["backups"]);
  const make = useAction({ again: true });
  const forget = useAction({ again: true });
  const [picked, setPicked] = useState<BackupRow | null>(null);
  const { copies = [], next = null, problem = null } = got.data ?? {};
  const coming = copies.find((c) => c.name === next);
  return (
    <Section title="Backups of your chats" about="Made once a day while Z7 Code runs. The last 7 days are kept on this computer. The files of your repos are not in them.">
      <Row title="Make one now" about={problem && <span className="text-ask">{problem}</span>} below={<ErrorText>{got.error ?? (problem ? null : make.error)}</ErrorText>}>
        <Button disabled={make.phase !== "ready"} onClick={() => void make.run(() => client.request("backups.make", {}))}>
          {make.phase === "ready" ? "Copy now" : "Copying…"}
        </Button>
      </Row>
      {coming && (
        <Row title={`Your chats go back to ${atWords(coming.at)}`} about={<span className="text-ask">Quit Z7 Code and start it again. It happens then.</span>} below={<ErrorText>{forget.error}</ErrorText>}>
          <Button disabled={forget.phase !== "ready"} onClick={() => void forget.run(() => client.request("backups.forget", { what: "next" }))}>
            Don’t go back
          </Button>
        </Row>
      )}
      {copies.map((c) => (
        <Row key={c.name} title={atWords(c.at)} about={c.kind === "before" ? `${sizeWords(c.bytes)}, how it was before you went back` : sizeWords(c.bytes)}>
          {c.name !== next && (
            <Button look="quiet" className="-mr-3" aria-label={`Go back to ${atWords(c.at)}`} onClick={() => setPicked(c)}>
              Go back to this
            </Button>
          )}
        </Row>
      ))}
      {got.data && copies.length === 0 && <Row title="None yet" about="The first one is made a minute after the start." />}
      {picked && (
        <Confirm title={`Go back to ${atWords(picked.at)}?`} yes="Go back at the next start" work={() => client.request("backups.restore", { name: picked.name })} onClose={() => setPicked(null)}>
          What you and agents wrote since then leaves the list. It is kept as a copy here, so you can go forward again. Automations are turned off, planned messages are removed, and your phone has to be connected again. Files in your repos stay as they are.
        </Confirm>
      )}
    </Section>
  );
}
