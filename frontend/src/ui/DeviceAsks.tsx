import { useState } from "react";
import type { DevicesView } from "../../../shared/link.ts";
import { leftText, onDevice } from "../logic/devices.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "./bits.tsx";
import { useAction, useAnswer, useNow } from "./hooks.ts";
import { useSoon } from "./later.tsx";

/** A device has the right link and code. Asked wherever the user is in the app, but only at the computer. */
export function DeviceAsks({ client }: { client: WsClient }) {
  const soon = useSoon();
  const { data } = useAnswer(client, "devices.get", onDevice() || !soon ? null : {}, ["devices"]);
  return data?.ask ? <Asks key={data.ask.id} client={client} ask={data.ask} /> : null;
}

function Asks({ client, ask }: { client: WsClient; ask: NonNullable<DevicesView["ask"]> }) {
  const act = useAction({ again: true });
  const [gone, setGone] = useState(false);
  const left = leftText(ask.until, useNow(1000));
  const answer = (yes: boolean) =>
    void act.run(async () => {
      await client.request("devices.answer", { id: ask.id, yes });
      setGone(true);
    });
  if (gone || left === null) return null;
  return (
    <Dialog title="A device wants to connect" onClose={() => answer(false)}>
      <div className="flex flex-col gap-4 p-4">
        <p className="text-lg font-medium [overflow-wrap:anywhere]">{ask.name}</p>
        <p>Say yes only if this is your device and you just typed the code on it. It can then do here what you can, also use the terminal.</p>
        <ErrorText>{act.error}</ErrorText>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-sm text-quiet tabular-nums">{left} left to answer</span>
          <Button disabled={act.phase !== "ready"} onClick={() => answer(false)}>No</Button>
          <Button look="main" disabled={act.phase !== "ready"} onClick={() => answer(true)}>Yes, connect it</Button>
        </div>
      </div>
    </Dialog>
  );
}
