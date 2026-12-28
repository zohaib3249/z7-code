import { useEffect, useRef, useState } from "react";
import type { Server } from "../../../../shared/servers.ts";
import { serverPlace } from "../../../../shared/servers.ts";
import { addressOf, readTab, SERVER_TABS, serverHref, type ServerTab } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, Link, Menu } from "../bits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { goTo, useOnce, useQuery } from "../hooks.ts";
import { useAct } from "./Act.tsx";
import { AgentsButton } from "./Agents.tsx";
import { Apps } from "./Apps.tsx";
import { Commands, KeepDialog } from "./Commands.tsx";
import { DockerPart } from "./Docker.tsx";
import { Files } from "./Files.tsx";
import { Overview } from "./Overview.tsx";
import { doing, Dot, Freshness, SMALL, useLive, type Say } from "./parts.tsx";
import { Ports } from "./Ports.tsx";
import { HostQuestion } from "./ServerForm.tsx";
import { ShellPanel, useShells } from "./Shells.tsx";

export const STATE = { on: ["good", "Connected"], connecting: ["ask", "Connecting…"], lost: ["bad", "Connection lost"], off: ["quiet", "Not connected"] } as const;
const LOOKS: readonly ServerTab[] = ["overview", "apps", "ports"];

/** One server: what runs on it, its files and commands, with a terminal beside any of them. */
export function ServerView({ client, server, servers, wide, say, onChange, onRemove }: { client: WsClient; server: Server; servers: readonly Server[]; /** Two parts fit beside each other. */ wide: boolean; say: Say; onChange: () => void; onRemove: () => void }) {
  const { id, state } = server;
  const { name } = server.fields;
  const query = new URLSearchParams(useQuery());
  const tab = readTab(query);
  const [paused, setPaused] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [below, setBelow] = useState(false);
  const [height, setHeight] = useSize("servers:terminal", 280, 120, () => innerHeight - 260);
  const [keeping, setKeeping] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const on = state === "on";
  const live = useLive(client, "servers.overview", on && LOOKS.includes(tab) ? { id } : null, paused ? null : 5_000);
  // The three tabs show the same look at the server.
  const last = useRef(live.data);
  if (live.data) last.current = live.data;
  const overview = (live.data ?? last.current)?.overview;
  const act = useAct(client, { id, name }, say, live.refresh);
  const shells = useShells(client, serverPlace(id));
  const trust = useOnce();
  const go = (t: ServerTab, path?: string) => goTo(serverHref(id, { tab: t, ...(path !== undefined && { path }) }));
  const shell = (folder: string | null) => void shells.open((size) => client.request("servers.terminal", { id, folder, ...size }));
  const showShell = (folder: string | null, anew = false) => {
    if (tab !== "terminal") setBelow(true);
    if (anew || shells.all?.length === 0) shell(folder);
  };
  const connect = () => void doing(say, async () => {
    setAnswered(null);
    await client.request("servers.connect", { id });
  });
  // The first press on the tab opens one.
  const opened = useRef(false);
  useEffect(() => {
    if (tab !== "terminal" || !on || opened.current || shells.all === null) return;
    opened.current = true;
    if (shells.all.length === 0) shell(null);
  });

  const files = query.get("path");
  const fix = () => void doing(say, async () => {
    await client.request("servers.fixKey", { path: server.fields.key ?? "" });
    await client.request("servers.connect", { id });
  });
  const body = () => {
    if (tab === "terminal") return null;
    if (LOOKS.includes(tab)) {
      if (!overview) return live.error ? <Blank title="The server can’t be looked at"><p className="text-quiet">{live.error}</p><Button onClick={live.refresh}>Try again</Button></Blank> : <p className="p-4 text-sm text-quiet">Looking at the server…</p>;
      const onApp = (key: string) => (setOpen(key), go("apps"));
      return (
        <>
          {live.error && <div className="border-b border-line px-3 py-2"><ErrorText>{live.error}</ErrorText></div>}
          {tab === "overview" ? <Overview of={overview} onApp={onApp} /> : tab === "apps" ? <Apps client={client} id={id} of={overview} open={open} onOpen={setOpen} onAct={act.start} wide={wide} /> : <Ports client={client} id={id} of={overview} onApp={onApp} onAct={act.start} say={say} />}
        </>
      );
    }
    if (tab === "docker") return <DockerPart client={client} at={id} name={name} wide={wide} say={say} onShell={(open) => (setBelow(true), void shells.open(open))} />;
    if (tab === "files") return <Files client={client} id={id} path={files} onPath={(p) => go("files", p)} onTerminal={(f) => showShell(f, true)} say={say} />;
    return <Commands client={client} servers={servers} only={id} say={say} />;
  };
  const [tone, word] = STATE[state];
  const terminal = tab === "terminal" || below;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2">
        <Dot tone={tone} title={word} />
        <h2 className="font-medium">{name}</h2>
        <span className="min-w-0 truncate font-mono text-xs text-quiet">{addressOf(server)}</span>
        {!on && <span className={`text-sm ${state === "lost" ? "text-bad" : "text-quiet"}`}>{word}</span>}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          <AgentsButton client={client} place={serverPlace(id)} name={name} agents={server.agents} say={say} />
          {on && tab !== "terminal" && <Button className={SMALL} aria-pressed={below} onClick={() => (below ? setBelow(false) : showShell(null))}>{below ? "Hide terminal" : "Terminal"}</Button>}
          {on ? <Button className={SMALL} onClick={() => void doing(say, () => client.request("servers.disconnect", { id }), "Disconnected.")}>Disconnect</Button> : <Button look="main" className={SMALL} disabled={state === "connecting"} onClick={connect}>{state === "lost" ? "Connect again" : "Connect"}</Button>}
          <Menu label={`More about ${name}`} items={[{ text: "Change", onPick: onChange }, { text: "What was run here", onPick: () => goTo(`/servers/history?of=${encodeURIComponent(serverPlace(id))}`) }, { text: "Remove", tone: "bad", onPick: onRemove }]} />
        </span>
      </header>
      {on ? (
        <>
          <div className="flex items-end border-b border-line pr-2">
            <nav aria-label="Parts of the server" className="tabs min-w-0 flex-1 border-b-0! px-4">
              {(Object.keys(SERVER_TABS) as ServerTab[]).map((t) => (
                <Link key={t} href={serverHref(id, { tab: t })} aria-current={tab === t ? "page" : undefined}>{SERVER_TABS[t]}</Link>
              ))}
            </nav>
            {LOOKS.includes(tab) && <span className="shrink-0 pb-1"><Freshness at={live.at} busy={live.busy} paused={paused} onPause={setPaused} onRefresh={live.refresh} /></span>}
          </div>
          {tab !== "terminal" && <div className="relative flex min-h-0 flex-1 flex-col">{body()}</div>}
          {terminal && (
            <>
              {tab !== "terminal" && <Divider label="Height of the terminal" size={height} onSize={setHeight} onUsual={() => setHeight(280)} grows="up" />}
              <div className={`flex min-h-0 ${tab === "terminal" ? "flex-1" : "shrink-0"}`} style={tab === "terminal" ? undefined : { height }}>
                <ShellPanel client={client} place={serverPlace(id)} shells={shells} onNew={() => shell(null)} onHide={tab === "terminal" ? null : () => setBelow(false)} onSave={setKeeping} none="No terminal is open. They end when you close them or disconnect." />
              </div>
            </>
          )}
        </>
      ) : (
        <Blank title={state === "connecting" ? `Connecting to ${name}…` : state === "lost" ? "The connection was lost" : server.problem ? "It did not connect" : `${name} is not connected`}>
          {server.problem ? <p className={state === "lost" ? "text-quiet" : "text-bad"}>{server.problem}</p> : state === "off" && <p className="text-quiet">Connect to see what runs on it, its files and a terminal.</p>}
          <div className="flex flex-wrap justify-center gap-2">
            {server.keyOpen && <Button look="main" onClick={fix}>Make the key private and connect</Button>}
            {state === "connecting" ? <Button onClick={() => void client.request("servers.disconnect", { id })}>Stop</Button> : !server.keyOpen && <Button look="main" onClick={connect}>{state === "lost" ? "Connect again" : "Connect"}</Button>}
            {server.problem && state === "off" && <Button onClick={onChange}>Change how to sign in</Button>}
          </div>
        </Blank>
      )}
      {server.asks && answered !== server.asks.fingerprint && (
        <Dialog title={server.asks.before === null ? "Is this the right server?" : "This server changed"} onClose={() => setAnswered(server.asks!.fingerprint)}>
          <div className="flex flex-col gap-4 p-4">
            <HostQuestion asks={server.asks} name={name} />
            <ErrorText>{trust.error}</ErrorText>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setAnswered(server.asks!.fingerprint)}>No, stop</Button>
              <Button look={server.asks.before === null ? "main" : "bad"} disabled={trust.busy} onClick={() => trust.run(() => client.request("servers.trust", { id, fingerprint: server.asks!.fingerprint }))}>
                {server.asks.before === null ? "It is the right one" : "I know why, go on"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {act.dialog}
      {keeping !== null && <KeepDialog client={client} first={{ command: keeping, servers: null }} servers={servers} say={say} onClose={() => setKeeping(null)} />}
    </div>
  );
}
