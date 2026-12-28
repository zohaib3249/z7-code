import { useEffect } from "react";
import { percent } from "../../logic/servers/view.ts";
import { bytesText } from "../../logic/database/grid.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, IconButton } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Meter, SMALL } from "./parts.tsx";

/** What is on its way to or from a server, below its files. */
export function Transfers({ client, id }: { client: WsClient; id: string }) {
  const { data, refresh } = useAnswer(client, "servers.transfers", {}, ["servers"]);
  const mine = data?.transfers.filter((t) => t.serverId === id) ?? [];
  const running = mine.some((t) => t.state === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, 700);
    return () => clearInterval(timer);
  }, [running, refresh]);
  if (mine.length === 0) return null;
  return (
    <section aria-label="Uploads and downloads" className="max-h-44 shrink-0 overflow-y-auto border-t border-line text-sm">
      <header className="sticky top-0 flex items-center bg-page px-3 py-1 text-xs text-quiet">
        <span className="flex-1">Uploads and downloads</span>
        {!running && (
          <Button look="quiet" className={SMALL} onClick={() => void client.request("servers.clearTransfers", {}).then(refresh)}>
            Clear
          </Button>
        )}
      </header>
      <ul>
        {mine.map((t) => (
          <li key={t.id} className="flex min-h-8 items-center gap-3 px-3 py-1">
            <span className="w-12 shrink-0 text-quiet">{t.way === "up" ? "Up" : "Down"}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{t.name}</span>
              {t.problem && <span className="block text-bad [overflow-wrap:anywhere]">{t.problem}</span>}
              {t.path && <span className="block truncate text-xs text-quiet">{t.path}</span>}
            </span>
            {t.state === "running" ? (
              <>
                <span className="w-24 shrink-0 max-sm:hidden">
                  <Meter label={`How far ${t.name} is`} value={t.bytes === null ? 0 : percent(t.done, t.bytes)} />
                </span>
                <span className="shrink-0 text-quiet tabular-nums">{t.bytes === null ? bytesText(t.done) : `${bytesText(t.done)} of ${bytesText(t.bytes)}`}</span>
                <IconButton icon="close" label={`Stop ${t.name}`} className="size-7!" onClick={() => void client.request("servers.stopTransfer", { transferId: t.id }).then(refresh)} />
              </>
            ) : (
              <span className={`shrink-0 ${t.state === "failed" ? "text-bad" : "text-quiet"}`}>{t.state === "done" ? "Done" : t.state === "stopped" ? "Stopped" : "Failed"}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
