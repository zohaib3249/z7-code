import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { ChatDraft } from "../logic/newChat.ts";
import { type Cluster, clusterPlace, DOCKER_HERE, isNear, type Server, type ServerFields, serverPlace, serverWords } from "../../../shared/servers.ts";
import { addressOf, clusterGroups, clusterHref, readFolded, readPlace, readTabs, serverGroups, serverHref } from "../logic/servers/view.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, ErrorText, Link, Menu, PageBar } from "../ui/bits.tsx";
import { BarBones } from "../ui/PageBones.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { Divider, useSize } from "../ui/Divider.tsx";
import { goTo, useAnswer, useQuery, useWidth } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { takeOutSecrets } from "../../../shared/secrets.ts";
import { AskAgent, AskHere } from "../ui/servers/AskAgent.tsx";
import { AddCluster } from "../ui/servers/AddCluster.tsx";
import { ClusterView } from "../ui/servers/ClusterView.tsx";
import { Commands } from "../ui/servers/Commands.tsx";
import { DockerView } from "../ui/servers/Docker.tsx";
import { Dot, Find, useSaid } from "../ui/servers/parts.tsx";
import { LocalNetwork } from "../ui/servers/LocalNetwork.tsx";
import { Past } from "../ui/servers/Past.tsx";
import { ServerForm } from "../ui/servers/ServerForm.tsx";
import { ServerView, STATE } from "../ui/servers/ServerView.tsx";

const FOLDED = "z7:servers:folded";
/** Below this the list lies over the rest. */
const TWO_FIT = 760;

export function Servers({ client, rest, draftOf }: { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft }) {
  const place = readPlace(rest);
  const query = new URLSearchParams(useQuery());
  const list = useAnswer(client, "servers.list", {}, ["servers"]);
  const kube = useAnswer(client, "cluster.list", {}, ["servers"]);
  const servers = useMemo(() => list.data?.servers ?? [], [list.data]);
  const clusters = useMemo(() => kube.data?.clusters ?? [], [kube.data]);
  const { say, line } = useSaid();
  const [form, setForm] = useState<{ server: Server | null; first: Partial<ServerFields> } | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Server | null>(null);
  const [forgetting, setForgetting] = useState<Cluster | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useWidth(box);
  const wide = width >= TWO_FIT;
  const [side, setSide] = useSize("servers:list", 232, 180, () => Math.max(180, Math.min(420, width - 480)));
  const [drawer, setDrawer] = useState(false);
  const server = place.at === "server" ? servers.find((s) => s.id === place.id) : undefined;
  const cluster = place.at === "cluster" ? clusters.find((c) => c.context === place.context) : undefined;
  const address = rest.join("/");
  /** What an agent can be asked about here. */
  const about = server ? { place: serverPlace(server.id), name: serverWords(server.fields), words: `the server “${serverWords(server.fields)}”` } : cluster ? { place: clusterPlace(cluster.context), name: cluster.name, words: `the cluster “${cluster.name}” (${cluster.context})` } : place.at === "docker" ? { place: DOCKER_HERE, name: "Docker on this computer", words: "Docker on this computer" } : null;
  const [asking, setAsking] = useState(false);
  /** From a terminal, for the next question about that place. */
  const [lines, setLines] = useState<{ place: string; text: string } | null>(null);
  const [askWidth, setAskWidth] = useSize("servers:ask", 360, 300, () => Math.max(300, Math.min(640, width - 560)));
  const ask = about && ((terminal: string) => {
    setAsking(true);
    if (terminal !== "") setLines({ place: about.place, text: takeOutSecrets(terminal).text });
  });
  const askBeside = width >= 900;
  useEffect(() => setDrawer(false), [address]);

  // "Add the server …" that an agent asked for: the form is filled in, the user saves it.
  const fresh = place.at === "new";
  useEffect(() => {
    if (!fresh) return;
    const [host, port, name, user] = ["host", "port", "name", "user"].map((k) => query.get(k));
    setForm({ server: null, first: { ...(host && { host }), ...(port && /^\d{1,5}$/.test(port) && { port: Number(port) }), ...(name && { name }), ...(user && { user }) } });
  }, [fresh]);
  const closeForm = () => {
    setForm(null);
    if (fresh) goTo("/servers", { replace: true });
  };

  if (!list.data && !list.error) return <BarBones title="Servers" />;
  if (!list.data)
    return (
      <Blank title="The servers can’t be shown">
        <ErrorText>{list.error}</ErrorText>
        <Button onClick={list.refresh}>Try again</Button>
      </Blank>
    );
  const add = () => setForm({ server: null, first: {} });
  const none = servers.length === 0 && clusters.length === 0 && (kube.data !== null || kube.error !== null);
  const items = <List servers={servers} clusters={clusters} error={kube.error} loading={!kube.data} here={address} onAdd={add} onAddCluster={() => setAdding(true)} />;
  const onlyList = !wide && (place.at === "none" || place.at === "new");
  const beside = width - (wide ? side : 0) - (asking && about && askBeside ? askWidth : 0) >= 720;
  return (
    <>
      <PageBar title="Servers" end={<>{ask && <Button aria-pressed={asking} onClick={() => (asking ? setAsking(false) : ask(""))}>Ask an agent</Button>}<Button onClick={add}>Add a server</Button><Menu label="More" items={[{ text: "Look in the local network", onPick: () => goTo("/servers/local") }, { text: "Add a cluster of AWS", onPick: () => setAdding(true) }]} /></>}>
        {!wide && !onlyList && <Button look="quiet" onClick={() => setDrawer(true)}>All servers</Button>}
      </PageBar>
      <div ref={setBox} className="relative flex min-h-0 flex-1">
        {onlyList ? <div className="flex min-h-0 flex-1 flex-col">{items}</div> : (wide || drawer) && (
          <>
            {!wide && <div className="absolute inset-0 z-30 bg-scrim" onClick={() => setDrawer(false)} />}
            <aside aria-label="Servers and clusters" onKeyDown={(e) => e.key === "Escape" && !wide && setDrawer(false)} className={`flex min-h-0 shrink-0 flex-col bg-page ${wide ? "" : "absolute inset-y-0 left-0 z-40 w-[min(300px,86%)] border-r border-line shadow-float"}`} style={wide ? { width: side } : undefined}>
              {items}
            </aside>
            {wide && <Divider label="Width of the list" size={side} onSize={setSide} grows="right" />}
          </>
        )}
        {!onlyList && (
          <AskHere value={ask}>
          <div className="flex min-w-0 flex-1 flex-col">
            {server ? <ServerView key={server.id} client={client} server={server} servers={servers} wide={beside} say={say} onChange={() => setForm({ server, first: {} })} onRemove={() => setRemoving(server)} />
              : cluster ? <ClusterView client={client} cluster={cluster} clusters={clusters} wide={beside} say={say} onForget={() => setForgetting(cluster)} />
              : place.at === "commands" ? <Commands client={client} servers={servers} only={null} say={say} />
              : place.at === "history" ? <Past client={client} servers={servers} clusters={clusters} wide={beside} say={say} />
              : place.at === "server" ? <Blank title="This server is not in your list any more"><p className="text-quiet">Choose another one, or add it again.</p></Blank>
              : place.at === "cluster" ? (kube.data ? <Blank title="This cluster is not known here"><p className="text-quiet">kubectl on this computer has no settings for it any more. Choose another one, or add it again.</p></Blank> : <Blank title={kube.error ? "The clusters can’t be shown" : "Loading…"}><ErrorText>{kube.error}</ErrorText>{kube.error && <Button onClick={kube.refresh}>Try again</Button>}</Blank>)
              : place.at === "local" ? <LocalNetwork client={client} servers={servers} onAdd={(first) => setForm({ server: null, first })} />
              : place.at === "docker" ? <DockerView client={client} wide={beside} say={say} />
              : none ? (
                <Blank title="No servers yet">
                  <p className="text-quiet">Connect to a server over SSH to see what runs on it, its files and a terminal. Kubernetes clusters that kubectl knows on this computer come by themselves, and so does Docker.</p>
                  <Button look="main" onClick={add}>Add a server</Button>
                  <Button onClick={() => goTo("/servers/local")}>Look in the local network</Button>
                  <Button look="quiet" onClick={() => setAdding(true)}>Add a cluster of AWS</Button>
                </Blank>
              ) : <Blank title="Pick a server or a cluster"><p className="text-quiet">They are in the list.</p></Blank>}
          </div>
          </AskHere>
        )}
        {asking && about && !onlyList && (
          <>
            {askBeside && <Divider label="Width of the agent" size={askWidth} onSize={setAskWidth} onUsual={() => setAskWidth(360)} grows="left" />}
            <div className={`flex min-h-0 flex-col ${askBeside ? "shrink-0" : "absolute inset-0 z-20"}`} style={askBeside ? { width: askWidth } : undefined}>
              <AskAgent key={about.place} client={client} place={about.place} name={about.name} about={about.words} terminal={lines?.place === about.place ? lines.text : null} onTerminal={(text) => setLines(text === null ? null : { place: about.place, text })} draftOf={draftOf} onClose={() => setAsking(false)} />
            </div>
          </>
        )}
      </div>
      {form && <ServerForm client={client} server={form.server} first={form.first} groups={[...new Set(servers.map((s) => s.fields.group).filter(Boolean))]} onClose={closeForm} onSaved={(s) => {
        setForm(null);
        list.refresh();
        goTo(serverHref(s.id), { replace: fresh });
        void client.request("servers.connect", { id: s.id }).catch(() => {});
      }} />}
      {adding && <AddCluster client={client} onClose={() => setAdding(false)} onAdded={(context) => (setAdding(false), kube.refresh(), goTo(clusterHref(context, { kind: "namespaces" })))} />}
      {removing && (
        <Confirm title={`Remove ${removing.fields.name}?`} yes="Remove" work={() => client.request("servers.remove", { id: removing.id })} then={() => goTo("/servers")} onClose={() => setRemoving(null)}>
          It leaves this list, and its password is deleted here. Its terminals here close. The server itself stays as it is.
        </Confirm>
      )}
      {forgetting && (
        <Confirm title={`Remove ${forgetting.name}?`} yes="Remove" work={() => client.request("cluster.forget", { context: forgetting.context })} then={() => goTo("/servers")} onClose={() => setForgetting(null)}>
          It leaves this list. The cluster itself stays as it is.
        </Confirm>
      )}
      {line}
    </>
  );
}

function List({ servers, clusters, error, loading, here, onAdd, onAddCluster }: { servers: readonly Server[]; clusters: readonly Cluster[]; error: string | null; loading: boolean; here: string; onAdd: () => void; onAddCluster: () => void }) {
  const [find, setFind] = useState("");
  const asked = find.trim().toLowerCase();
  const fits = (...texts: (string | null)[]) => texts.join(" ").toLowerCase().includes(asked);
  const some = servers.filter((s) => fits(s.fields.name, s.fields.group, s.fields.host));
  const known = clusters.filter((c) => fits(c.name, c.account, c.region, c.profile));
  const row = "flex min-h-8 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-hover aria-[current=page]:bg-picked pointer-coarse:min-h-11";
  /** Where one was in it last, else its namespaces. */
  const toCluster = (c: Cluster) => {
    const tab = readTabs(localStorage.getItem("z7:servers:tabs")).findLast((t) => t.context === c.context);
    return tab ? clusterHref(c.context, { ns: tab.namespace }) : clusterHref(c.context, { kind: "namespaces" });
  };
  const head = "px-2 pt-2 pb-1 text-xs text-quiet";
  const agents = <span title="Agents may use it" className="shrink-0 text-quiet"><Icon name="spark" size={12} /></span>;
  const [folded, setFolded] = useState(() => readFolded(localStorage.getItem(FOLDED)));
  /** One kind of place. A search looks into folded ones too. */
  const part = (name: string, count: number, children: ReactNode) => {
    const open = asked !== "" || !folded.includes(name);
    const fold = () => {
      const next = open ? [...folded, name] : folded.filter((n) => n !== name);
      localStorage.setItem(FOLDED, JSON.stringify(next));
      setFolded(next);
    };
    return (
      <section className="flex flex-col not-first:mt-2">
        <button type="button" aria-expanded={open} disabled={asked !== ""} onClick={fold} className="flex min-h-8 items-center gap-1.5 rounded-md px-1 text-left text-sm font-medium enabled:hover:bg-hover pointer-coarse:min-h-11">
          <Icon name={open ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {count > 0 && <span className="pr-1 text-xs font-normal text-quiet tabular-nums">{count}</span>}
        </button>
        {open && <div className="flex flex-col pl-2.5">{children}</div>}
      </section>
    );
  };
  const [near, far] = [servers.filter((s) => isNear(s.fields.host)), servers.filter((s) => !isNear(s.fields.host))];
  const groupsOf = (all: readonly Server[]) => serverGroups(all.filter((s) => some.includes(s))).map((g) => (
    <div key={g.name} className="flex flex-col">
      {(g.name || serverGroups(all).length > 1) && <span className={head}>{g.name || "Without a group"}</span>}
      {g.all.map((s) => (
        <Link key={s.id} href={serverHref(s.id)} aria-current={here === `on/${s.id}` ? "page" : undefined} title={`${addressOf(s)}, ${STATE[s.state][1].toLowerCase()}`} className={row}>
          <Dot tone={s.asks ? "ask" : STATE[s.state][0]} />
          <span className="min-w-0 flex-1 truncate">{s.fields.name}</span>
          {s.agents.may !== "no" && agents}
        </Link>
      ))}
    </div>
  ));
  return (
    <>
      {servers.length + clusters.length > 6 && <div className="border-b border-line p-2"><Find label="Search" value={find} onChange={setFind} /></div>}
      <nav aria-label="Servers" className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {part("Servers (VPS)", far.length, (
          <>
            {far.length === 0 && <button type="button" onClick={onAdd} className={`${row} text-left text-accent`}>Add a server</button>}
            {groupsOf(far)}
          </>
        ))}
        {part("Local network", near.length, (
          <>
            {groupsOf(near)}
            <Link href="/servers/local" aria-current={here === "local" ? "page" : undefined} className={`${row} text-quiet`}>
              <Icon name="search" size={13} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">Find computers</span>
            </Link>
          </>
        ))}
        {part("Kubernetes (EKS)", clusters.length, (
          <>
            {loading && !error && <span className="px-2 text-sm text-quiet">Loading…</span>}
            {error && <div className="px-2"><ErrorText>{error}</ErrorText></div>}
            {clusterGroups(known).map((g) => (
              <div key={g.name} className="flex flex-col">
                {(g.name || clusterGroups(clusters).length > 1) && <span className={head}>{g.name || "Not from AWS"}</span>}
                {g.all.map((c) => (
                  <Link key={c.context} href={toCluster(c)} aria-current={here === `cluster/${c.context}` ? "page" : undefined} title={c.context} className={row}>
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    {c.profile && c.profile !== c.name && <span className="min-w-0 truncate text-xs text-quiet">{c.profile}</span>}
                    {c.agents.may !== "no" && agents}
                  </Link>
                ))}
              </div>
            ))}
            {!loading && clusters.length === 0 && !error && <button type="button" onClick={onAddCluster} className={`${row} text-left text-quiet`}>Add a cluster of AWS</button>}
          </>
        ))}
        {part("Docker", 0, (
          <Link href="/servers/docker" aria-current={here === "docker" ? "page" : undefined} className={row}>
            <span className="min-w-0 flex-1 truncate">This computer</span>
          </Link>
        ))}
        {asked !== "" && some.length + known.length === 0 && <p className="p-2 text-sm text-quiet">Nothing has this in its name.</p>}
      </nav>
      <div className="flex shrink-0 flex-col border-t border-line p-2">
        {servers.length > 0 && <Link href="/servers/commands" aria-current={here === "commands" ? "page" : undefined} className={row}>Commands on several servers</Link>}
        <Link href="/servers/history" aria-current={here === "history" ? "page" : undefined} className={row}>History</Link>
      </div>
    </>
  );
}
