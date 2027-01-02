import { useCallback, useEffect, useState } from "react";
import type { FoundServer, Server, ServerFields } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import { hostOs } from "../../logic/os.ts";
import { serverHref } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, Link } from "../bits.tsx";


/** "raspberrypi.local" → "raspberrypi" */
const short = (name: string) => name.replace(/\.(local|lan|home|fritz\.box)$/i, "");

/** Computers around this one that let somebody in over ssh. */
export function LocalNetwork({ client, servers, onAdd }: { client: WsClient; servers: readonly Server[]; onAdd: (first: Partial<ServerFields>) => void }) {
  const [found, setFound] = useState<FoundServer[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const look = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setFound((await client.request("servers.scan", {})).found);
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  }, [client]);
  // What was just added shows up as saved.
  const many = servers.length;
  useEffect(() => void look(), [look, many]);
  if (!found)
    return (
      <Blank title={busy ? "Looking in your network…" : "The network could not be looked at"}>
        {busy ? <p className="text-quiet">It asks every address nearby whether it takes SSH. This takes a few seconds.</p> : <><ErrorText>{error}</ErrorText><Button onClick={() => void look()}>Try again</Button></>}
      </Blank>
    );
  if (found.length === 0)
    return (
      <Blank title={busy ? "Looking again…" : "No computer with SSH was found"}>
        <p className="text-quiet">Check that the other computer is on, in the same network, and that SSH is switched on there. On a Mac it is called Remote Login; on Windows it is OpenSSH Server, under Optional features.</p>
        {/* Only macOS asks whether an app may look around the network. Not known (a phone): as always. */}
        {(hostOs() ?? "mac") === "mac" && <p className="text-quiet">On this Mac, look in System Settings, Privacy &amp; Security, Local Network: Z7 Code has to be allowed there.</p>}
        <Button look="main" disabled={busy} onClick={() => void look()}>Look again</Button>
      </Blank>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-3 px-4 py-2">
        <h2 className="font-medium">Local network</h2>
        <span role="status" className="text-sm text-quiet">{busy ? "Looking…" : `${found.length} ${found.length === 1 ? "computer takes" : "computers take"} SSH`}</span>
        <Button className="ml-auto" disabled={busy} onClick={() => void look()}>Look again</Button>
      </header>
      <ErrorText>{error}</ErrorText>
      <ul className="flex flex-col border-t border-line">
        {found.map((f) => {
          const saved = servers.find((s) => s.id === f.savedId);
          const address = `${f.host}${f.port === 22 ? "" : `:${f.port}`}`;
          const title = saved?.fields.name ?? (f.name ? short(f.name) : address);
          return (
            <li key={address} className="flex min-h-13 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{title}</span>
                <span className="truncate text-xs text-quiet">{[title === address ? null : address, f.system, saved && saved.fields.host !== f.host && !/[a-z]/i.test(saved.fields.host) ? `was at ${saved.fields.host}` : null].filter(Boolean).join(" · ") || "Does not say what it is"}</span>
              </span>
              {saved ? <Link href={serverHref(saved.id)} className="inline-flex min-h-8 items-center rounded-md border border-edge px-3 text-sm hover:border-quiet pointer-coarse:min-h-10">Open</Link> : <Button onClick={() => onAdd({ host: f.host, port: f.port, ...(f.name && { name: short(f.name) }) })}>Add</Button>}
            </li>
          );
        })}
      </ul>
      <p className="px-4 py-3 text-sm text-quiet">When the address of a saved one changes, the app finds it here by its fingerprint and connects.</p>
    </div>
  );
}
