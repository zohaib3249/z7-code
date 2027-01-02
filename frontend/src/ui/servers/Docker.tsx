import { type ReactNode, useMemo, useState } from "react";
import { DOCKER_HERE, type DockerClean, type DockerContainer, type DockerDo, type DockerImage, type DockerKind, type DockerLook, type DockerNetwork, type DockerVolume } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import { hostOs } from "../../logic/os.ts";
import { memoryText, natural, portText } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, Exact, Menu, type MenuItem, TextField } from "../bits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { goTo, useAnswer, useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { AgentsButton } from "./Agents.tsx";
import { LogView } from "./LogView.tsx";
import { Bar, doing, Find, Freshness, Side, SMALL, State, Table, useLive, type Column, type Say, type Sort } from "./parts.tsx";
import { ShellPanel, useShells } from "./Shells.tsx";

const PARTS = { containers: "Containers", images: "Images", volumes: "Volumes", networks: "Networks" } as const;
type Part = keyof typeof PARTS;
const TONE = { on: "good", off: "quiet", failed: "bad", changing: "ask" } as const;
const SAY: Record<DockerDo, string> = { start: "Start", stop: "Stop", restart: "Restart", remove: "Remove" };
const DONE: Record<DockerDo, string> = { start: "started", stop: "stopped", restart: "started again", remove: "removed" };
const CLEAR: Record<DockerClean, [title: string, text: string]> = {
  containers: ["Stopped containers", "Every container that does not run is removed, with what was written inside it. Volumes stay."],
  images: ["Images nothing uses", "Every image without a container is removed. It is downloaded or built again when it is needed."],
  cache: ["Build cache", "The next builds take longer once."],
};
type Shell = Parameters<ReturnType<typeof useShells>["open"]>[0];
/** What is asked before it is done. `send` gets the password for sudo when a server wants one. */
interface Ask {
  title: string;
  text: string;
  yes: string;
  bad: boolean;
  send: (password: string | null) => Promise<{ asks: null | "password" | "again"; said: string }>;
}
const doOf = (c: DockerContainer): DockerDo[] => (c.state === "on" || c.state === "changing" || c.words.startsWith("Up") ? ["restart", "stop"] : ["start"]);

/** Docker of this computer. */
export function DockerView({ client, wide, say }: { client: WsClient; wide: boolean; say: Say }) {
  const shells = useShells(client, DOCKER_HERE);
  const agents = useAnswer(client, "docker.agents", {}, ["servers"]).data?.agents;
  const [below, setBelow] = useState(false);
  const [height, setHeight] = useSize("servers:terminal", 280, 120, () => innerHeight - 260);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2">
        <h2 className="font-medium">Docker on this computer</h2>
        <span className="ml-auto flex items-center gap-1.5">
          {agents && <AgentsButton client={client} place={DOCKER_HERE} name="Docker on this computer" agents={agents} say={say} />}
          {(shells.all?.length ?? 0) > 0 && <Button className={SMALL} aria-pressed={below} onClick={() => setBelow(!below)}>{below ? "Hide shells" : "Shells"}</Button>}
          <Menu label="More about Docker" items={[{ text: "What was done here", onPick: () => goTo(`/servers/history?of=${encodeURIComponent(DOCKER_HERE)}`) }]} />
        </span>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <DockerPart client={client} at={null} name="this computer" wide={wide} say={say} onShell={(open) => (setBelow(true), void shells.open(open))} />
      </div>
      {below && (
        <>
          <Divider label="Height of the shells" size={height} onSize={setHeight} onUsual={() => setHeight(280)} grows="up" />
          <div className="flex min-h-0 shrink-0" style={{ height }}>
            <ShellPanel client={client} place={DOCKER_HERE} shells={shells} onNew={null} onHide={() => setBelow(false)} none="No shell is open. Open a container and press Shell." />
          </div>
        </>
      )}
    </div>
  );
}

/** Containers, images, volumes and networks, of a server (`at`) or of this computer. */
export function DockerPart({ client, at, name, wide, say, onShell }: { client: WsClient; at: string | null; /** Of the server, or "this computer". */ name: string; wide: boolean; say: Say; onShell: (open: Shell) => void }) {
  const [paused, setPaused] = useState(false);
  const live = useLive(client, "docker.look", { at }, paused ? null : 6_000);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [clearing, setClearing] = useState(false);
  const look = live.data;
  const refresh = live.refresh;
  const act = (kind: DockerKind, ids: string[], label: string, what: DockerDo, text: string | null) => {
    const send = async (password: string | null) => {
      const { asks } = await client.request("docker.act", { at, kind, ids, name: label, do: what, password });
      if (asks === null) refresh();
      return { asks, said: `${label.replace(/^all of /, "All of ")} ${label.startsWith("all of ") ? "are" : "is"} ${DONE[what]}.` };
    };
    const next = { title: `${SAY[what]} ${label}?`, text: text ?? "", yes: SAY[what], bad: what === "remove" || what === "stop", send };
    if (text !== null) return setAsk(next);
    void send(null).then(({ asks, said }) => (asks === null ? say(said) : setAsk(next)), (err: unknown) => (say(plainError(err), true), refresh()));
  };
  if (!look) return live.error ? <Blank title="Docker can’t be looked at"><p className="text-quiet">{live.error}</p><Button onClick={refresh}>Try again</Button></Blank> : <p className="p-4 text-sm text-quiet">Looking at Docker…</p>;
  if (look.state !== "on") return <NotThere look={look} at={at} name={name} busy={live.busy} onRefresh={refresh} onStart={() => void doing(say, () => client.request("docker.open", {}), "Docker is starting. That can take a minute.")} />;
  return (
    <>
      {live.error && <div className="border-b border-line px-3 py-2"><ErrorText>{live.error}</ErrorText></div>}
      {look.elsewhere && <p className="border-b border-line px-4 py-2 text-sm text-ask">Docker is set to work on another computer: {look.elsewhere}. What you change here changes there.</p>}
      <Lists client={client} at={at} look={look} wide={wide} act={act} onShell={onShell} fresh={<Freshness brief at={live.at} busy={live.busy} paused={paused} onPause={setPaused} onRefresh={refresh} />} onClear={() => setClearing(true)} />
      {clearing && <Clear client={client} at={at} name={name} onClose={() => setClearing(false)} onPick={(what) => {
        setClearing(false);
        setAsk({
          title: `Clear: ${CLEAR[what][0].toLowerCase()}`, text: CLEAR[what][1], yes: "Clear", bad: true,
          send: async (password) => {
            const r = await client.request("docker.clean", { at, what, password });
            if (r.asks === null) refresh();
            return { asks: r.asks, said: r.freed === null ? "Cleared." : `Cleared. ${r.freed} are free again.` };
          },
        });
      }} />}
      {ask && <AskDialog ask={ask} name={name} say={say} onClose={() => (setAsk(null), refresh())} />}
    </>
  );
}

function NotThere({ look, at, name, busy, onRefresh, onStart }: { look: DockerLook; at: string | null; name: string; busy: boolean; onRefresh: () => void; onStart: () => void }) {
  const on = at === null ? "on this computer" : `on ${name}`;
  const [title, text] = look.state === "off" ? ["Docker is not running", at === null ? "Start it to see its containers. This page notices by itself." : "It is there but does not run. Start its service under Apps and services."]
    : look.state === "closed" ? ["You may not use Docker there", `Your user has no right to it ${on}. Add it to the group “docker”, or sign in as an administrator.`]
    : [`There is no Docker ${on}`, at === null ? `Install Docker Desktop${(hostOs() ?? "mac") === "mac" ? ", OrbStack" : ""} or Podman, then come back.` : "Neither Docker nor Podman was found there."];
  return (
    <Blank title={title}>
      <p className="text-quiet">{text}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {look.state === "off" && at === null && <Button look="main" onClick={onStart}>Start Docker</Button>}
        <Button disabled={busy} onClick={onRefresh}>Look again</Button>
      </div>
    </Blank>
  );
}

type ActOn = (kind: DockerKind, ids: string[], label: string, what: DockerDo, text: string | null) => void;
const idOf = (r: { id: string }) => r.id;
const quiet = (text: string | null) => <span className="text-quiet">{text}</span>;

function Lists({ client, at, look, wide, act, onShell, fresh, onClear }: { client: WsClient; at: string | null; look: DockerLook; wide: boolean; act: ActOn; onShell: (open: Shell) => void; fresh: ReactNode; onClear: () => void }) {
  const [part, setPart] = useState<Part>("containers");
  const [find, setFind] = useState("");
  const [project, setProject] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>({ by: "project", down: false });
  const usage = useLive(client, "docker.usage", part === "containers" && look.containers.some((c) => c.state === "on") ? { at } : null, 15_000);
  const used = useMemo(() => new Map(usage.data?.usage.map((u) => [u.id, u])), [usage.data]);
  const projects = [...new Set(look.containers.flatMap((c) => (c.project === null ? [] : [c.project])))].sort();
  const asked = find.trim().toLowerCase();
  const has = (...texts: (string | null)[]) => texts.join(" ").toLowerCase().includes(asked);
  const mine = look.containers.filter((c) => project === "" || c.project === project);
  const containers = useMemo(() => {
    const rank = { failed: 0, changing: 1, on: 2, off: 3 };
    const by = (a: DockerContainer, b: DockerContainer) => (sort.by === "state" ? rank[a.state] - rank[b.state] : sort.by === "cpu" || sort.by === "memory" ? (used.get(a.id)?.[sort.by] ?? -1) - (used.get(b.id)?.[sort.by] ?? -1) : sort.by === "project" ? Number(a.project === null) - Number(b.project === null) || (a.project ?? "").localeCompare(b.project ?? "") : 0);
    return mine.filter((c) => has(c.name, c.image, c.project, c.words, ...c.ports.map(portText))).sort((a, b) => (sort.down ? -1 : 1) * (by(a, b) || (sort.by === "name" ? natural(a.name, b.name) : 0)) || natural(a.name, b.name));
  }, [look, project, asked, sort, used]);

  const doIt = (c: DockerContainer, what: DockerDo) =>
    act("container", [c.id], c.name, what, what === "start" ? null : what === "stop" ? "Whoever uses it gets no answer until it is started again." : what === "restart" ? "It is away for a moment, and what it is doing now is cut off." : "The container goes, with what was written inside it. Its image and its volumes stay.");
  const items = (c: DockerContainer): MenuItem[] => [...doOf(c), "remove" as const].map((d) => ({ text: SAY[d], onPick: () => doIt(c, d), ...((d === "stop" || d === "remove") && { tone: "bad" as const }) }));
  const every = (what: "start" | "stop" | "restart") => act("container", mine.map(idOf), `all of ${project}`, what, what === "start" ? null : `${mine.length === 1 ? "Its container" : `All its ${mine.length} containers`} ${what === "stop" ? "stop until they are started again." : "are away for a moment."}`);
  const remove = (kind: DockerKind, id: string, label: string, text: string) => <Menu label={`What to do with ${label}`} items={[{ text: "Remove", tone: "bad", onPick: () => act(kind, [id], label, "remove", text) }]} />;

  const columns: Column<DockerContainer>[] = [
    { id: "name", head: "Name", width: "minmax(0,2fr)", sort: true, cell: (c) => <><span className="font-medium">{c.name}</span><span className="ml-2 text-quiet">{c.image}</span></> },
    { id: "state", head: "State", width: "minmax(130px,1fr)", sort: true, cell: (c) => <State tone={TONE[c.state]}>{c.words || "Not started"}</State> },
    { id: "ports", head: "Ports", width: "minmax(80px,120px)", from: 620, cell: (c) => quiet(c.ports.filter((p) => p.here !== null).map(portText).join(", ")) },
    ...(projects.length > 0 ? [{ id: "project", head: "Project", width: "minmax(60px,110px)", sort: true, from: 540, cell: (c: DockerContainer) => quiet(c.project) }] : []),
    { id: "cpu", head: "CPU", width: "52px", sort: true, right: true, from: 700, cell: (c) => { const n = used.get(c.id)?.cpu; return n === undefined || n === null ? "" : `${n < 10 ? Number(n.toFixed(1)) : Math.round(n)}%`; } },
    { id: "memory", head: "Memory", width: "72px", sort: true, right: true, from: 700, cell: (c) => { const n = used.get(c.id)?.memory; return n === undefined || n === null ? "" : memoryText(n); } },
  ];
  const images: Column<DockerImage>[] = [
    { id: "name", head: "Name", width: "minmax(0,1fr)", cell: (i) => <><span className="font-medium">{i.name ?? "Without a name"}</span>{i.tag && <span className="ml-2 text-quiet">{i.tag}</span>}</> },
    { id: "used", head: "Used", width: "72px", cell: (i) => quiet(i.used ? "Yes" : "No") },
    { id: "made", head: "Made", width: "110px", from: 520, cell: (i) => quiet(i.made) },
    { id: "size", head: "Size", width: "72px", right: true, cell: (i) => i.size },
  ];
  const volumes: Column<DockerVolume>[] = [
    { id: "name", head: "Name", width: "minmax(0,1fr)", cell: (v) => <span className="font-medium">{v.id}</span> },
    { id: "project", head: "Project", width: "minmax(60px,140px)", from: 480, cell: (v) => quiet(v.project) },
    { id: "used", head: "Used", width: "72px", cell: (v) => quiet(v.used ? "Yes" : "No") },
  ];
  const networks: Column<DockerNetwork>[] = [
    { id: "name", head: "Name", width: "minmax(0,1fr)", cell: (n) => <span className="font-medium">{n.name}</span> },
    { id: "project", head: "Project", width: "minmax(60px,140px)", from: 480, cell: (n) => quiet(n.project) },
    { id: "driver", head: "Kind", width: "90px", cell: (n) => quiet(n.driver) },
  ];
  const nothing = (what: string) => (asked ? "Nothing has this in its name." : `There are no ${what}.`);
  const opened = part === "containers" ? look.containers.find((c) => c.id === open) : undefined;
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Bar>
          <div role="group" aria-label="What to show" className="segments max-w-full overflow-x-auto">
            {(Object.keys(PARTS) as Part[]).map((p) => (
              <button key={p} type="button" aria-pressed={part === p} onClick={() => (setPart(p), setOpen(null))}>{PARTS[p]}</button>
            ))}
          </div>
          {part === "containers" && projects.length > 0 && <Select aria-label="Project" className="min-h-7! max-w-44" value={project} options={[{ value: "", label: "All projects" }, ...projects.map((p) => ({ value: p, label: p }))]} onPick={setProject} />}
          {part === "containers" && project !== "" && mine.length > 0 && <Menu label={`All of ${project}`} items={[{ text: "Start all", onPick: () => every("start") }, { text: "Restart all", onPick: () => every("restart") }, { text: "Stop all", tone: "bad", onPick: () => every("stop") }]} />}
          <Find label="Search" value={find} onChange={setFind} className="min-w-28 flex-1" />
          <Button look="quiet" className={SMALL} onClick={onClear}>Clear up</Button>
          {fresh}
        </Bar>
        {part === "containers" ? <Table label="Containers" rows={containers} keyOf={idOf} columns={columns} sort={sort} onSort={setSort} open={open} onOpen={(c) => setOpen(c.id)} menu={(c) => <Menu label={`What to do with ${c.name}`} items={items(c)} />} empty={nothing("containers")} />
          : part === "images" ? <Table label="Images" rows={look.images.filter((i) => has(i.name, i.tag))} keyOf={idOf} columns={images} menu={(i) => remove("image", i.id, i.name ? `${i.name}:${i.tag}` : "this image", "It is downloaded or built again when it is needed.")} empty={nothing("images")} />
          : part === "volumes" ? <Table label="Volumes" rows={look.volumes.filter((v) => has(v.id, v.project))} keyOf={idOf} columns={volumes} menu={(v) => remove("volume", v.id, v.id, "All data in it is gone for good, like the content of a database.")} empty={nothing("volumes")} />
          : <Table label="Networks" rows={look.networks.filter((n) => has(n.name, n.project))} keyOf={idOf} columns={networks} menu={(n) => (n.fixed ? null : remove("network", n.id, n.name, "Containers that need it don’t start until it is made again."))} empty={nothing("networks")} />}
      </div>
      {opened && (
        <Side title={opened.name} about={[opened.image, opened.project].filter(Boolean).join(", ")} over={!wide} onClose={() => setOpen(null)} actions={
          <span className="flex flex-wrap justify-end gap-1.5">
            {opened.state === "on" && <Button className={SMALL} onClick={() => onShell((size) => client.request("docker.shell", { at, id: opened.id, ...size }))}>Shell</Button>}
            {doOf(opened).map((d) => <Button key={d} className={SMALL} onClick={() => doIt(opened, d)}>{SAY[d]}</Button>)}
            <Menu label="More" items={[{ text: "Remove", tone: "bad", onPick: () => doIt(opened, "remove") }]} />
          </span>
        }>
          <Details key={opened.id} client={client} at={at} of={opened} />
        </Side>
      )}
      {open !== null && part === "containers" && !opened && <Side title="It is gone" over={!wide} onClose={() => setOpen(null)}><p className="p-4 text-sm text-quiet">This container is not there any more.</p></Side>}
    </div>
  );
}

function Details({ client, at, of }: { client: WsClient; at: string | null; of: DockerContainer }) {
  const [tab, setTab] = useState<"log" | "about">("log");
  const about = useLive(client, "docker.about", tab === "about" ? { at, id: of.id } : null, null);
  // Those of a server are opened on its tab Ports.
  const ports = at === null && of.state === "on" ? of.ports.filter((p) => p.here !== null && p.proto === "tcp") : [];
  return (
    <>
      {ports.length > 0 && (
        <p className="flex flex-wrap gap-x-3 border-b border-line px-4 py-2 text-sm">
          {ports.map((p) => <a key={p.here} href={`http://localhost:${p.here}`} target="_blank" rel="noreferrer" className="text-accent">localhost:{p.here}</a>)}
        </p>
      )}
      <div role="tablist" className="tabs px-4">
        <button type="button" role="tab" aria-selected={tab === "log"} onClick={() => setTab("log")}>Log</button>
        <button type="button" role="tab" aria-selected={tab === "about"} onClick={() => setTab("about")}>Details</button>
      </div>
      {tab === "log" ? <LogView client={client} about={JSON.stringify([at, of.id])} start={() => client.request("docker.logs", { at, id: of.id })} name={of.name} /> : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <ErrorText>{about.error}</ErrorText>
          {about.data ? <Exact className="text-xs!">{about.data.text || "Docker says nothing about it."}</Exact> : !about.error && <p className="text-sm text-quiet">Loading…</p>}
        </div>
      )}
    </>
  );
}

const SPACE: Record<string, string> = { Images: "Images", Containers: "Containers", "Local Volumes": "Volumes", "Build Cache": "Build cache" };
/** How much room Docker takes, and what can be cleared. */
function Clear({ client, at, name, onClose, onPick }: { client: WsClient; at: string | null; name: string; onClose: () => void; onPick: (what: DockerClean) => void }) {
  const space = useLive(client, "docker.space", { at }, null);
  return (
    <Dialog title={`Clear up Docker on ${name}`} onClose={onClose}>
      <div className="flex flex-col gap-4 overflow-y-auto p-4">
        {space.data ? (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-quiet"><th className="py-1 font-normal">What</th><th className="py-1 text-right font-normal">Takes</th><th className="py-1 text-right font-normal">Not in use</th></tr></thead>
            <tbody>{space.data.rows.map((r) => <tr key={r.what} className="border-t border-line"><td className="py-1.5">{SPACE[r.what] ?? r.what}</td><td className="text-right tabular-nums">{r.size}</td><td className="text-right tabular-nums">{r.free}</td></tr>)}</tbody>
          </table>
        ) : space.error ? <ErrorText>{space.error}</ErrorText> : <p className="text-sm text-quiet">Counting…</p>}
        <div className="flex flex-wrap gap-2">
          {(Object.keys(CLEAR) as DockerClean[]).map((w) => <Button key={w} onClick={() => onPick(w)}>{CLEAR[w][0]}</Button>)}
        </div>
        <p className="text-sm text-quiet">Volumes hold data, so they are only removed one by one, in their list.</p>
      </div>
    </Dialog>
  );
}

function AskDialog({ ask, name, say, onClose }: { ask: Ask; name: string; say: Say; onClose: () => void }) {
  const [asks, setAsks] = useState<null | "password" | "again">(ask.text === "" ? "password" : null);
  const [password, setPassword] = useState("");
  const once = useOnce();
  return (
    <Dialog title={asks ? `Password on ${name}` : ask.title} onClose={onClose}>
      <form className="flex flex-col gap-4 p-4" onSubmit={(e) => {
        e.preventDefault();
        once.run(async () => {
          const r = await ask.send(asks ? password : null);
          setPassword("");
          if (r.asks) return setAsks(r.asks);
          say(r.said);
          onClose();
        });
      }}>
        {asks ? (
          <>
            <p>{asks === "again" ? "This password was not right. Try once more." : `Only an administrator may do this on ${name}. Type the password you use for sudo there.`}</p>
            <TextField aria-label="Password for sudo" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
            <p className="text-sm text-quiet">It is not saved. The app forgets it when you disconnect.</p>
          </>
        ) : <p className="[overflow-wrap:anywhere]">{name !== "this computer" && `This is on ${name}. `}{ask.text}</p>}
        <ErrorText>{once.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look={ask.bad && !asks ? "bad" : "main"} disabled={once.busy || (asks !== null && password === "")}>{once.busy ? "One moment…" : asks ? "Go on" : ask.yes}</Button>
        </div>
      </form>
    </Dialog>
  );
}
