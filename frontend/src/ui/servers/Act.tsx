import { useState } from "react";
import type { ServerDo, ServerThing } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { useOnce } from "../hooks.ts";
import type { Say } from "./parts.tsx";

const YES: Record<ServerDo, string> = { start: "Start", stop: "Stop", restart: "Restart", boot: "Start at boot", noboot: "Don’t start at boot", end: "End it", kill: "End it at once" };
const DONE: Record<ServerDo, (n: string) => string> = { start: (n) => `${n} is started.`, stop: (n) => `${n} is stopped.`, restart: (n) => `${n} is started again.`, boot: (n) => `${n} starts when the server starts.`, noboot: (n) => `${n} no longer starts by itself.`, end: (n) => `${n} was told to end.`, kill: (n) => `${n} was ended.` };
const WILL: Partial<Record<ServerDo, string>> = {
  stop: "Whoever uses it gets no answer until it is started again.",
  restart: "It is away for a moment, and what it is doing now is cut off.",
  end: "It is asked to end and can still save what it is doing.",
  kill: "It ends without saving anything.",
};
export interface Act {
  thing: ServerThing;
  what: ServerDo;
  name: string;
  warn: string | null;
}

/** Starts and stops what runs on a server. What takes something away asks first; a password of sudo is asked for when the server wants it. */
export function useAct(client: WsClient, server: { id: string; name: string }, say: Say, then: () => void) {
  const [act, setAct] = useState<(Act & { asks: null | "password" | "again" }) | null>(null);
  const [password, setPassword] = useState("");
  const once = useOnce();
  const send = async (a: Act, word: string | null) => {
    const { asks } = await client.request("servers.act", { id: server.id, thing: a.thing, do: a.what, password: word });
    setPassword("");
    if (asks) return setAct({ ...a, asks });
    setAct(null);
    say(DONE[a.what](a.name));
    then();
  };
  const start = (a: Act) => {
    once.fresh();
    if (WILL[a.what]) setAct({ ...a, asks: null });
    else send(a, null).catch((err: unknown) => say(plainError(err), true));
  };
  const dialog = act && (
    <Dialog title={act.asks ? `Password on ${server.name}` : `${YES[act.what]}: ${act.name}`} onClose={() => (setAct(null), setPassword(""))}>
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          once.run(() => send(act, act.asks ? password : null));
        }}
      >
        {act.asks ? (
          <>
            <p>{act.asks === "again" ? "This password was not right. Try once more." : `Only an administrator may do this on ${server.name}. Type the password you use for sudo there.`}</p>
            <TextField aria-label="Password for sudo" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
            <p className="text-sm text-quiet">It is not saved. The app forgets it when you disconnect.</p>
          </>
        ) : (
          <>
            <p>
              {YES[act.what]} <b className="font-medium">{act.name}</b> on <b className="font-medium">{server.name}</b>? {WILL[act.what]}
            </p>
            {act.warn && <p role="alert" className="text-bad">{act.warn}</p>}
          </>
        )}
        <ErrorText>{once.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={() => (setAct(null), setPassword(""))}>Cancel</Button>
          <Button type="submit" look={act.asks || act.what === "restart" ? "main" : "bad"} disabled={once.busy || (act.asks !== null && password === "")}>
            {once.busy ? "One moment…" : act.asks ? "Go on" : YES[act.what]}
          </Button>
        </div>
      </form>
    </Dialog>
  );
  return { start, dialog };
}
