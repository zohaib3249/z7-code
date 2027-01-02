import { Divider, useSize } from "../ui/Divider.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Question } from "../logic/database/talks.ts";
import type { DbConnection } from "../../../shared/database.ts";
import { closeTabs, openManage, openQuery, withoutConnection, type Tab } from "../logic/database/tabs.ts";
import { plainError } from "../logic/errors.ts";
import type { ChatDraft } from "../logic/newChat.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, IconButton, PageBar, Popover, type MenuItem } from "../ui/bits.tsx";
import { BarBones } from "../ui/PageBones.tsx";
import { AboutTab } from "../ui/database/About.tsx";
import { Approve, type Ask } from "../ui/database/Approve.tsx";
import { Claude } from "../ui/database/Claude.tsx";
import { ConnectionDialog } from "../ui/database/ConnectionForm.tsx";
import { BenchContext, deskOf, Stage, useTabs, type Bench } from "../ui/database/desk.tsx";
import { KeptDialog } from "../ui/database/Kept.tsx";
import { ManageTab } from "../ui/database/ManageTab.tsx";
import { QueryTab } from "../ui/database/QueryTab.tsx";
import { RemoveDialog } from "../ui/database/Remove.tsx";
import { TableTab } from "../ui/database/TableTab.tsx";
import { forgetText } from "../ui/database/texts.ts";
import { Tree } from "../ui/database/Tree.tsx";
import { useAnswer, useWidth } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";

/** Below this the tree lies over the rest. */
const TWO_FIT = 700;
const CLAUDE = "z7:db:claude-open";

export function Databases({ client }: { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft }) {
  const desk = deskOf(client);
  const tabs = useTabs(desk);
  const { data, error, refresh } = useAnswer(client, "db.list", {}, ["databases"]);
  const connections = useMemo(() => data?.connections ?? [], [data]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [form, setForm] = useState<{ connection: DbConnection | null } | null>(null);
  const [removing, setRemoving] = useState<DbConnection | null>(null);
  const [kept, setKept] = useState<"saved" | "past" | null>(null);
  const [said, setSaid] = useState<{ text: string; tone: "quiet" | "bad" } | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useWidth(box);
  const wide = width >= TWO_FIT;
  const [side, setSide] = useSize("db:tree", 260, 180, () => Math.max(180, Math.min(560, width - 420)));
  const [drawer, setDrawer] = useState(false);
  const [asking, setAsking] = useState<string[] | null>(null);
  const tab = tabs.all.find((t) => t.id === tabs.open);
  const [claude, setClaude] = useState(() => localStorage.getItem(CLAUDE) === "open" && innerWidth > 1100);
  const [claudeWidth, setClaudeWidth] = useSize("db:claude", 360, 300, () => Math.max(300, width - (wide ? side : 0) - 380));
  const beside = width - (wide ? side : 0) >= 680;
  const showClaude = useCallback((on: boolean) => {
    setClaude(on);
    try {
      localStorage.setItem(CLAUDE, on ? "open" : "");
    } catch {
      // Only not kept.
    }
  }, []);
  // What Claude is asked about: the open tab, else what was clicked last in the list.
  const only = connections.length === 1 ? connections[0] : connections.find((c) => c.state === "on");
  const about = connections.find((c) => c.id === (tab ? tab.connectionId : (desk.place?.connectionId ?? only?.id)));
  const aboutDatabase = tab ? ("database" in tab ? tab.database : null) : (desk.place?.database ?? null);

  const say = useCallback((text: string, tone: "quiet" | "bad" = "quiet") => setSaid({ text, tone }), []);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), said.tone === "bad" ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [said]);
  useEffect(() => {
    for (const c of connections) if (c.state === "off") desk.leaving.delete(c.id);
  }, [connections, desk]);
  const closeAsk = useCallback(() => setAsk(null), []);
  const again = useCallback(
    async (id: string, method: "db.connect" | "db.disconnect", yes = false) => {
      if (method === "db.connect") (desk.wanted.add(id), desk.leaving.delete(id));
      else (desk.wanted.delete(id), desk.leaving.add(id));
      desk.catalog.forget(id);
      try {
        await client.request(method, { id, ...(yes && { yes }) });
      } catch (err) {
        say(plainError(err), "bad");
        desk.leaving.delete(id);
      }
      if (method === "db.disconnect") desk.catalog.forget(id);
      refresh();
    },
    [client, desk, say, refresh],
  );
  const bench = useMemo<Bench>(() => ({ desk, connections, ask: setAsk, form: (connection) => setForm({ connection }), connect: (id) => void again(id, "db.connect"), disconnect: (id) => void again(id, "db.disconnect"), remove: setRemoving, say,
    claude: (question?: Question) => {
      showClaude(true);
      const now = desk.getTabs();
      const at = now.all.find((t) => t.id === now.open);
      if (question && at?.connectionId) void desk.talks.ask(at.connectionId, "database" in at ? at.database : null, question);
    },
  }), [desk, connections, say, again, showClaude]);

  const newQuery = () => {
    const from = desk.place ?? tab ?? { connectionId: only?.id ?? null, database: null };
    desk.setTabs((t) => openQuery(t, { connectionId: from.connectionId, database: "database" in from ? from.database : null }));
  };
  const close = (ids: readonly string[], sure = false) => {
    if (!sure && ids.some((id) => (desk.steps.get(id)?.length ?? 0) > 0 || desk.runs.isOpen(id))) return setAsking([...ids]);
    for (const id of ids) {
      if (desk.getTabs().all.find((t) => t.id === id)?.kind === "query") desk.runs.close(id);
      desk.steps.delete(id);
    }
    desk.setTabs((t) => closeTabs(t, ids));
    // After the editor let go of them.
    setTimeout(() => ids.forEach(forgetText));
    setAsking(null);
  };

  const waits = connections.find((c) => c.asks !== null && c.state === "off" && desk.wanted.has(c.id));
  const answer = (c: DbConnection, yes: boolean) => again(c.id, yes ? "db.connect" : "db.disconnect", yes);
  if (!data && !error) return <BarBones title="Databases" />;
  if (!data)
    return (
      <Blank title="The databases can’t be shown">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </Blank>
    );
  const dialogs = (
    <>
      {form && (
        <ConnectionDialog
          client={client}
          connection={form.connection}
          onClose={() => setForm(null)}
          onSaved={(c) => {
            if (form.connection) desk.catalog.forget(c.id);
            else if (tabs.all.length === 0 && connections.length === 0) desk.setTabs((t) => openQuery(t, { connectionId: c.id }));
            setForm(null);
            refresh();
          }}
        />
      )}
      {removing && <RemoveDialog client={client} connection={removing} onClose={() => setRemoving(null)} onDone={() => (desk.catalog.forget(removing.id), desk.setTabs((t) => withoutConnection(t, removing.id)), refresh())} />}
      {waits && (
        <Dialog title={`Connect to ${waits.fields.name}`} onClose={() => void answer(waits, false)}>
          <div className="flex flex-col gap-4 p-4">
            <p>{waits.asks}</p>
            <p className="text-sm text-quiet">You are asked this once for this connection.</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => void answer(waits, false)}>Not now</Button>
              <Button look="main" autoFocus onClick={() => void answer(waits, true)}>
                Start it and connect
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {ask && <Approve ask={ask} onClose={closeAsk} />}
      {kept && <KeptDialog what={kept} onWhat={setKept} onClose={() => setKept(null)} />}
      {asking && (
        <Dialog title="Close without saving?" onClose={() => setAsking(null)}>
          <div className="flex flex-col gap-4 p-4">
            <p>{asking.some((id) => desk.runs.isOpen(id)) ? "A transaction is still open there. When you close it, what it changed is taken back." : "There are changes in the table that are not saved. When you close it, they are gone."}</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => close(asking, true)}>Close it</Button>
              <Button look="main" autoFocus onClick={() => setAsking(null)}>
                Keep it open
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {said && (
        <p role={said.tone === "bad" ? "alert" : "status"} className={`fixed bottom-14 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-md border border-edge bg-float px-3 py-2 text-sm shadow-float [overflow-wrap:anywhere] ${said.tone === "bad" ? "text-bad" : ""}`}>
          {said.text}
        </p>
      )}
    </>
  );

  return (
    <BenchContext value={bench}>
      <PageBar title="Databases">
        <p className="text-sm text-quiet max-md:sr-only">Agents can’t reach what you connect here.</p>
      </PageBar>
      <div ref={setBox} className="relative flex min-h-0 flex-1">
        {connections.length === 0 && tabs.all.length === 0 ? (
          <Blank title="No databases yet">
            <p className="text-quiet">Look at tables, run queries and manage PostgreSQL, MySQL, SQL Server and SQLite, also those in a Kubernetes cluster.</p>
            <Button look="main" onClick={() => setForm({ connection: null })}>
              Add a connection
            </Button>
          </Blank>
        ) : (
          <>
            {(wide || drawer) && (
              <>
                {!wide && <div className="absolute inset-0 z-30 bg-scrim" onClick={() => setDrawer(false)} />}
                <aside aria-label="Connections" onKeyDown={(e) => e.key === "Escape" && !wide && setDrawer(false)} className={`flex min-h-0 shrink-0 flex-col bg-page ${wide ? "" : "absolute inset-y-0 left-0 z-40 w-[min(320px,86%)] border-r border-line shadow-float"}`} style={wide ? { width: side } : undefined}>
                  <Tree onPicked={() => setDrawer(false)} />
                </aside>
                {wide && <Divider label="Width of the list" size={side} onSize={setSide} grows="right" />}
              </>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <TabBar tabs={tabs.all} open={tabs.open} connections={connections} unsaved={(id) => (desk.steps.get(id)?.length ?? 0) > 0} onOpen={(id) => desk.setTabs((t) => ({ ...t, open: id }))} onClose={close} onNew={newQuery} onTree={wide ? null : () => setDrawer(true)} claude={claude} onClaude={() => showClaude(!claude)} />
              <div className="relative flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col">
              {tab?.kind === "about" ? (
                <AboutTab key={tab.id} tab={tab} />
              ) : tab?.kind === "query" ? (
                <QueryTab key={tab.id} tab={tab} onHistory={setKept} />
              ) : tab?.kind === "table" ? (
                <TableTab key={tab.id} tab={tab} />
              ) : tab?.kind === "manage" ? (
                <ManageTab key={tab.id} tab={tab} />
              ) : (
                <Blank title="Open a table or write a query">
                  <p className="text-quiet">Tables are in the list: open a connection first.</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button look="main" onClick={newQuery}>
                      New query
                    </Button>
                    <Button onClick={() => setKept("saved")}>Saved queries</Button>
                    {connections.length === 1 && <Button onClick={() => (desk.wanted.add(connections[0]!.id), desk.setTabs((t) => openManage(t, connections[0]!.id)))}>Logins and sessions</Button>}
                  </div>
                </Blank>
              )}
              </div>
              {claude && (
                <>
                  {beside && <Divider label="Width of Claude" size={claudeWidth} onSize={setClaudeWidth} grows="left" />}
                  <div className={beside ? "flex min-h-0 shrink-0" : "absolute inset-0 z-30 flex bg-page"} style={beside ? { width: claudeWidth } : undefined}>
                    <Claude connection={about} database={aboutDatabase} hasEditor={tab?.kind === "query"} over={!beside} onClose={() => showClaude(false)} />
                  </div>
                </>
              )}
              </div>
            </div>
          </>
        )}
      </div>
      {dialogs}
    </BenchContext>
  );
}

function TabBar({ tabs, open, connections, unsaved, onOpen, onClose, onNew, onTree, claude, onClaude }: { tabs: readonly Tab[]; open: string | null; connections: readonly DbConnection[]; unsaved: (id: string) => boolean; onOpen: (id: string) => void; onClose: (ids: readonly string[]) => void; onNew: () => void; onTree: (() => void) | null; claude: boolean; onClaude: () => void }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const of = (t: Tab) => connections.find((c) => c.id === t.connectionId);
  const nameOf = (t: Tab) => (t.kind === "query" ? t.title : t.kind === "table" ? t.name : `${t.kind === "manage" ? "Manage " : ""}${of(t)?.fields.name ?? "Connection"}`);
  const items = (id: string): MenuItem[] => [{ text: "Close", onPick: () => onClose([id]) }, ...(tabs.length > 1 ? [{ text: "Close the others", onPick: () => onClose(tabs.flatMap((t) => (t.id === id ? [] : [t.id]))) }, { text: "Close all", onPick: () => onClose(tabs.map((t) => t.id)) }] : [])];
  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-canvas">
      {onTree && (
        <button type="button" onClick={onTree} className="flex shrink-0 items-center gap-1.5 border-r border-line px-3 text-sm text-quiet hover:text-ink">
          <Icon name="bucket" size={14} />
          Tables
        </button>
      )}
      <div
        ref={list}
        role="tablist"
        aria-label="Open queries and tables"
        className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]"
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const at = tabs.findIndex((t) => t.id === open) + (e.key === "ArrowLeft" ? -1 : 1);
          const next = tabs[(at + tabs.length) % tabs.length];
          if (!next) return;
          e.preventDefault();
          onOpen(next.id);
          list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
        }}
      >
        {tabs.map((t) => {
          const on = t.id === open;
          const c = of(t);
          return (
            <div
              key={t.id}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ id: t.id, x: e.clientX, y: e.clientY });
              }}
              onAuxClick={(e) => e.button === 1 && onClose([t.id])}
              ref={on ? (el) => void el?.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" } as ScrollIntoViewOptions) : undefined}
              className={`group/tab flex max-w-60 shrink-0 items-center border-r border-line pl-3 text-sm ${on ? "-mb-px bg-page" : "text-quiet hover:bg-hover hover:text-ink"}`}
            >
              <button type="button" role="tab" data-tab={t.id} aria-selected={on} tabIndex={on ? 0 : -1} title={[nameOf(t), c && `${c.fields.name}, ${c.fields.stage}`].filter(Boolean).join(" on ")} onClick={() => onOpen(t.id)} className="flex min-w-0 items-center gap-2 self-stretch">
                {(t.kind === "table" || t.kind === "about") && <Icon name={t.kind === "table" ? "table" : "bucket"} size={13} className="text-quiet" />}
                <span className="truncate">{nameOf(t)}</span>
                {c?.fields.stage === "prod" && <Stage stage="prod" />}
              </button>
              <button type="button" aria-label={`Close ${nameOf(t)}`} title="Close" onClick={() => onClose([t.id])} className="group/x mx-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-hover">
                {unsaved(t.id) && <span className="size-1.5 rounded-full bg-ink group-hover/x:hidden" />}
                <span className={unsaved(t.id) ? "hidden group-hover/x:block" : on ? "" : "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100"}>
                  <Icon name="close" size={13} />
                </span>
              </button>
            </div>
          );
        })}
      </div>
      <IconButton icon="plus" label="New query" onClick={onNew} className="mx-1 size-7! self-center" />
      <span className="flex-1" />
      <button type="button" aria-pressed={claude} title="Ask Claude about this database" onClick={onClaude} className={`flex shrink-0 items-center gap-1.5 border-l border-line px-3 text-sm ${claude ? "bg-page text-ink" : "text-quiet hover:text-ink"}`}>
        <Icon name="spark" size={14} />
        <span className="max-sm:sr-only">Ask Claude</span>
      </button>
      {menu && <Popover label="This tab" items={items(menu.id)} at={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
