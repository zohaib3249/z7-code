import { useState, type FormEvent } from "react";
import type { DbPast, DbSaved } from "../../../../shared/database.ts";
import { countText, timeText } from "../../logic/database/grid.ts";
import { change, openQuery, type QueryTab } from "../../logic/database/tabs.ts";
import { rowsOf } from "../../logic/pages.ts";
import { plainError } from "../../logic/errors.ts";
import { age } from "../../logic/sidebar.ts";
import { Button, Dialog, ErrorText, IconButton, TextField } from "../bits.tsx";
import { useAnswer, useNow } from "../hooks.ts";
import { MorePages, usePages, useTyped } from "../pages.tsx";
import { useBench } from "./desk.tsx";

/** `of.id` = one that is saved already: only what it is called and what it is for change. */
export function SaveDialog({ of, onClose, onSaved }: { of: Omit<DbSaved, "id" | "at"> & { id: string | null }; onClose: () => void; onSaved: (saved: DbSaved) => void }) {
  const { desk, say } = useBench();
  const [name, setName] = useState(of.name);
  const [about, setAbout] = useState(of.about);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === "") return;
    setBusy(true);
    try {
      onSaved(await desk.client.request("db.keep", { ...of, name: name.trim(), about: about.trim() }));
      say(`Saved as ${name.trim()}`);
      onClose();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={of.id === null ? "Save this query" : "Name and description"} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          Name
          <TextField autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Orders of last month" autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          Description (if you like)
          <textarea value={about} maxLength={2000} onChange={(e) => setAbout(e.target.value)} placeholder="What it shows, and when you need it" className="field min-h-20 field-sizing-content max-h-[40vh] resize-none" />
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={busy || name.trim() === ""}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Saved queries, and everything that ran. A click opens it in a tab. */
export function KeptDialog({ what, onWhat, onClose }: { what: "saved" | "past"; onWhat: (w: "saved" | "past") => void; onClose: () => void }) {
  const { desk, connections } = useBench();
  const [typed, setTyped] = useState("");
  const text = useTyped(typed, 200);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<DbSaved | null>(null);
  const now = useNow();
  const saved = useAnswer(desk.client, "db.saved", what === "saved" ? {} : null, ["databases"]);
  const past = useAnswer(desk.client, "db.past", what === "past" ? { id: null, text } : null, []);
  const ran = usePages(text, past.data, (before) => desk.client.request("db.past", { id: null, text, before }), (p) => (p.more ? p.past.at(-1)!.id : null));
  const nameOf = (id: string | null) => connections.find((c) => c.id === id)?.fields.name ?? null;
  const has = (s: DbSaved) => `${s.name} ${s.about} ${s.sql}`.toLowerCase().includes(text.trim().toLowerCase());
  const open = (o: { sql: string; connectionId: string | null; database: string | null }, s?: DbSaved) => {
    desk.setTabs((t) => openQuery(t, { sql: o.sql, connectionId: nameOf(o.connectionId) === null ? null : o.connectionId, database: o.database, ...(s && { savedId: s.id, title: s.name }) }));
    onClose();
  };
  const openPast = async (p: DbPast) => {
    setError(null);
    try {
      open(p.cut ? { ...p, sql: (await desk.client.request("db.pastSql", { id: p.id })).sql } : p);
    } catch (err) {
      setError(plainError(err));
    }
  };
  const forget = async (s: DbSaved) => {
    setError(null);
    try {
      await desk.client.request("db.forget", { id: s.id });
      desk.setTabs((t) => t.all.reduce((all, tab) => (tab.kind === "query" && tab.savedId === s.id ? change<QueryTab>(all, tab.id, { savedId: null }) : all), t));
      saved.refresh();
    } catch (err) {
      setError(plainError(err));
    }
  };
  const row = "group flex min-h-11 w-full min-w-0 flex-1 flex-col justify-center gap-0.5 px-2 py-1.5 text-left";
  const where = (o: DbSaved | DbPast) => [nameOf(o.connectionId), o.database].filter(Boolean).join(", ");
  const list = what === "saved" ? saved.data?.saved.filter(has) : past.data && rowsOf(ran.pages, (p) => p.past, (p) => p.id);
  return (
    <Dialog title="Queries" onClose={onClose} className="h-[min(40rem,90dvh)] w-[min(46rem,94vw)]!">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <div className="segments">
          {(["saved", "past"] as const).map((w) => (
            <button key={w} type="button" aria-pressed={what === w} onClick={() => onWhat(w)}>
              {w === "saved" ? "Saved" : "What ran before"}
            </button>
          ))}
        </div>
        <TextField type="search" aria-label="Search in the queries" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} className="min-w-40 flex-1 text-sm!" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        <ErrorText>{error ?? saved.error ?? past.error}</ErrorText>
        {!list && !saved.error && !past.error && <p className="p-3 text-sm text-quiet">Loading…</p>}
        {list?.length === 0 && <p className="p-3 text-sm text-quiet">{text.trim() ? `Nothing found for “${text.trim()}”` : what === "saved" ? "Nothing saved yet. Write a query and press Save." : "Nothing ran yet."}</p>}
        <ul>
          {list?.map((o) => (
            <li key={o.id} className="flex items-center border-b border-line hover:bg-raised">
              <button type="button" className={row} onClick={() => ("name" in o ? open(o, o) : void openPast(o))}>
                {"name" in o && <span className="w-full truncate text-sm font-medium">{o.name}</span>}
                {"name" in o && o.about !== "" && <span className="line-clamp-2 w-full text-sm whitespace-pre-line [overflow-wrap:anywhere]">{o.about}</span>}
                <span className={`w-full truncate font-mono text-xs ${"name" in o ? "text-quiet" : ""}`}>{o.sql.replace(/\s+/g, " ")}</span>
                <span className="flex w-full gap-2 text-xs text-quiet">
                  {where(o) !== "" && <span className="truncate">{where(o)}</span>}
                  <span className="shrink-0">{age(o.at, now)}</span>
                  {"ok" in o && (o.ok ? <span className="shrink-0">{[o.rows !== null && countText(o.rows, "row"), timeText(o.ms)].filter(Boolean).join(", ")}</span> : <span className="shrink-0 text-bad">Failed</span>)}
                </span>
              </button>
              {"name" in o && (
                <Button look="quiet" className="shrink-0 text-xs!" aria-label={`Change the name and description of ${o.name}`} onClick={() => setEditing(o)}>
                  Change
                </Button>
              )}
              {"name" in o && <IconButton icon="close" label={`Remove ${o.name} from the saved ones`} onClick={() => void forget(o)} />}
            </li>
          ))}
        </ul>
        {what === "past" && <MorePages of={ran} className="py-1.5">Show older</MorePages>}
      </div>
      {editing && (
        <SaveDialog
          of={editing}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            desk.setTabs((t) => t.all.reduce((all, tab) => (tab.kind === "query" && tab.savedId === s.id ? change<QueryTab>(all, tab.id, { title: s.name }) : all), t));
            saved.refresh();
          }}
        />
      )}
    </Dialog>
  );
}
