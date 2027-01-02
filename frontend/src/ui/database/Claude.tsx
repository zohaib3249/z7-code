import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import type { DbConnection, DbLook } from "../../../../shared/database.ts";
import { cellLine, countText, timeText } from "../../logic/database/grid.ts";
import { failed } from "../../logic/database/talks.ts";
import { openQuery } from "../../logic/database/tabs.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, ErrorText, Exact, IconButton } from "../bits.tsx";
import { Icon } from "../icons.tsx";
import { keyName, SMALL, Stage, useBench } from "./desk.tsx";

/** Claude beside whatever is open. It reads where the user let it; a change is for the user to run. */
export function Claude({ connection, database, hasEditor, over, onClose }: { connection: DbConnection | undefined; database: string | null; hasEditor: boolean; /** It lies over the tab: it goes when something is put there. */ over: boolean; onClose: () => void }) {
  return (
    <section aria-label="Claude" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {connection ? (
        <Talk key={connection.id} connection={connection} database={database} hasEditor={hasEditor} over={over} onClose={onClose} />
      ) : (
        <>
          <Head onClose={onClose} />
          <p className="p-3 text-sm text-quiet">Click a connection in the list, or open a table or a query. Then ask here what you want to know about it.</p>
        </>
      )}
    </section>
  );
}

const Head = ({ children, onClose }: { children?: ReactNode; onClose: () => void }) => (
  <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-1 pl-3 text-sm">
    <h2 className="font-medium">Claude</h2>
    <span className="flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
    <IconButton icon="close" label="Close Claude" className="size-7!" onClick={onClose} />
  </header>
);

function Talk({ connection, database, hasEditor, over, onClose }: { connection: DbConnection; database: string | null; hasEditor: boolean; /** It lies over the tab: it goes when something is put there. */ over: boolean; onClose: () => void }) {
  const { desk, say } = useBench();
  const { talks } = desk;
  const { id, fields } = connection;
  const talk = useSyncExternalStore(talks.onChange, () => talks.of(id));
  const busy = talks.isBusy(id);
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const prod = fields.stage === "prod";
  const never = fields.kind === "sqlserver";
  const reads = !never && (prod ? talk.yes : fields.claude === true);
  useEffect(() => void end.current?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions), [talk.turns, talk.turns.at(-1)?.told]);

  const now = () => (hasEditor ? (desk.pen?.now() ?? null) : null);
  const ask = (words: string, sql: string | null) => {
    desk.wanted.add(id);
    void talks.ask(id, database, { text: words, sql, error: null });
  };
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    const words = text.trim();
    if (words === "" || busy) return;
    setText("");
    ask(words, now());
  };
  const may = async (yes: boolean) => {
    setAsking(true);
    try {
      await talks.may(id, yes);
      if (!yes) say("Claude no longer reads rows here. What it had read is forgotten.");
    } catch (err) {
      say(plainError(err), "bad");
    }
    setAsking(false);
  };
  const open = (sql: string) => {
    desk.setTabs((t) => openQuery(t, { connectionId: id, database, sql }));
    if (over) onClose();
  };
  const put = (sql: string, how: "below" | "instead") => {
    desk.pen?.put(sql, how);
    if (over) onClose();
  };
  return (
    <>
      <Head onClose={onClose}>
        <span className="min-w-0 truncate text-xs text-quiet">{[fields.name, database].filter(Boolean).join(", ")}</span>
        <Stage stage={fields.stage} />
        <span className="flex-1" />
        {talk.turns.length > 0 && <IconButton icon="plus" label="New conversation" className="size-7!" onClick={() => talks.anew(id)} />}
      </Head>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
        {talk.turns.length === 0 && (
          <div className="flex flex-col gap-2 text-sm">
            <p>{reads ? "Ask in plain words. Claude looks it up and shows each statement it ran." : "Say what you want to know, and Claude writes the SQL. You look at it and run it yourself."}</p>
            <p className="text-quiet">{reads ? "It only reads, a few rows at a time. When something has to change, it writes the statement and you run it." : `Claude sees the names of tables and columns, and the SQL you wrote. It never sees passwords or where the database is${never ? ". It can’t read rows here: SQL Server has no way to make sure that nothing is changed" : ""}.`}</p>
          </div>
        )}
        {!never && !reads && !talk.later && (
          <section aria-label="May Claude read rows?" className="flex flex-col gap-2 rounded-md border border-edge p-3 text-sm">
            <h3 className="font-medium">May Claude read rows in {fields.name}?</h3>
            <p>
              Then it answers with what is really in there. The rows it reads are sent to Claude.
              {prod && <span className="text-ask"> This is production: real data of real people may be in them.</span>}
            </p>
            <p className="text-quiet">{prod ? "Your yes is for this conversation only." : "Your yes is kept for this connection. You can take it back in its menu in the list."}</p>
            <div className="flex flex-wrap justify-end gap-1.5">
              <Button className={SMALL} disabled={asking} onClick={() => talks.later(id)}>
                Not now
              </Button>
              <Button look="main" className={SMALL} disabled={asking || busy} onClick={() => void may(true)}>
                Let it read
              </Button>
            </div>
          </section>
        )}
        {talk.turns.map((turn, i) => {
          const { asked, told } = turn;
          return (
          <article key={i} aria-busy={!told.done} className="flex flex-col gap-2.5 text-sm">
            <p className="rounded-md bg-raised px-3 py-2 [overflow-wrap:anywhere]">{asked}</p>
            {told.looks.map((l, n) => (
              <Look key={n} look={l} onOpen={() => open(l.sql)} />
            ))}
            {!told.done && told.looks.at(-1)?.ms !== null && <p className="animate-pulse text-quiet">Thinking…</p>}
            {told.stopped && <p className="text-ask">You stopped it.</p>}
            <ErrorText>{told.error}</ErrorText>
            {i === talk.turns.length - 1 && failed(turn) && (
              <Button className={`${SMALL} self-start`} onClick={() => (desk.wanted.add(id), void talks.again(id, database))}>
                Ask again
              </Button>
            )}
            {told.answer && <p role="status" className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{told.answer}</p>}
            {told.sql && (
              <div className="flex flex-col gap-1.5">
                <Exact className="max-h-72 overflow-y-auto text-xs!">{told.sql}</Exact>
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasEditor && (
                    <Button className={SMALL} onClick={() => put(told.sql!, "below")}>
                      Put it in the editor
                    </Button>
                  )}
                  {hasEditor && now() !== null && (
                    <Button look="quiet" className={SMALL} title="In place of the statement at the cursor, or of what is marked" onClick={() => put(told.sql!, "instead")}>
                      Replace mine
                    </Button>
                  )}
                  <Button look={hasEditor ? "quiet" : "plain"} className={SMALL} onClick={() => open(told.sql!)}>
                    Open in a query tab
                  </Button>
                </div>
                <p className="text-xs text-quiet">This did not run. Look at it and run it yourself.</p>
              </div>
            )}
          </article>
          );
        })}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
        <textarea
          aria-label="Ask Claude"
          autoFocus={matchMedia("(pointer: fine)").matches && talk.turns.length === 0}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), send())}
          placeholder={reads ? "How many orders came in last week?" : "Orders of the last 30 days by country"}
          className="field w-full resize-none text-sm!"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {never ? null : reads ? (
            <button type="button" title="Take it back" disabled={asking} onClick={() => void may(false)} className="flex items-center gap-1 text-xs text-quiet hover:text-ink">
              <Icon name="eye" size={13} />
              Reads rows. Stop that
            </button>
          ) : (
            talk.later && (
              <button type="button" disabled={asking || busy} onClick={() => void may(true)} title={`The rows it reads are sent to Claude${prod ? ", for this conversation only" : ""}`} className="flex items-center gap-1 text-xs text-accent hover:underline">
                <Icon name="eye" size={13} />
                Let it read rows
              </button>
            )
          )}
          <span className="flex-1" />
          {hasEditor && !busy && (
            <Button
              look="quiet"
              className={SMALL}
              title="What the statement at the cursor does"
              onClick={() => {
                const sql = now();
                sql === null ? say("Put the cursor into a statement first.", "bad") : ask("Explain this statement.", sql);
              }}
            >
              Explain mine
            </Button>
          )}
          {busy ? (
            <Button className={SMALL} onClick={() => void talks.stop(id)}>
              Stop
            </Button>
          ) : (
            <Button type="submit" look="main" className={SMALL} disabled={text.trim() === ""} title={`Ask (${keyName("Return", "Enter")})`}>
              Ask
            </Button>
          )}
        </div>
      </form>
    </>
  );
}

const SHOWN = 5;
/** One statement it ran, and what came back. All of it as plain text: it is data. */
function Look({ look: { sql, why, result, message, ms }, onOpen }: { look: DbLook; onOpen: () => void }) {
  const [all, setAll] = useState(false);
  const rows = result?.rows ?? [];
  return (
    <section aria-label={why || "A statement it ran"} className="flex flex-col overflow-hidden rounded-md border border-line">
      <header className="flex items-start gap-2 bg-canvas py-1 pr-1 pl-2.5 text-xs">
        <span className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">{why || "Looks something up"}</span>
        <Button look="quiet" className="min-h-6! shrink-0 px-1.5! text-xs! pointer-coarse:min-h-10!" title="Open this statement in a query tab" onClick={onOpen}>
          Open in a query tab
        </Button>
      </header>
      <pre tabIndex={0} aria-label="Statement" className="max-h-40 overflow-auto border-t border-line px-2.5 py-1.5 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{sql}</pre>
      {message && <p className="border-t border-line px-2.5 py-1.5 text-xs text-ask [overflow-wrap:anywhere]">{message}</p>}
      {result && rows.length > 0 && (
        <div tabIndex={0} role="region" aria-label="Rows that came back" className="max-h-64 overflow-auto border-t border-line">
          <table className="w-full border-collapse font-mono text-xs">
            <thead>
              <tr>
                {result.columns.map((c, i) => (
                  <th key={i} scope="col" className={`sticky top-0 bg-canvas px-2 py-1 font-medium whitespace-nowrap ${c.numeric ? "text-right" : "text-left"}`}>
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, all ? undefined : SHOWN).map((r, i) => (
                <tr key={i} className="border-t border-line/70">
                  {r.map((c, n) => (
                    <td key={n} className={`max-w-56 truncate px-2 py-0.5 ${result.columns[n]?.numeric ? "text-right tabular-nums" : ""}`}>{c === null ? <span className="text-quiet italic">NULL</span> : cellLine(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer className="flex items-center gap-2 border-t border-line px-2.5 py-1 text-xs text-quiet tabular-nums">
        {ms === null ? <span className="animate-pulse">Running…</span> : <span>{result ? `${countText(rows.length, "row")}${result.more ? " read, there are more" : ""}, ${timeText(ms)}` : "Nothing was read"}</span>}
        {rows.length > SHOWN && (
          <button type="button" onClick={() => setAll(!all)} className="ml-auto text-accent hover:underline">
            {all ? "Fewer" : `Show all ${rows.length}`}
          </button>
        )}
      </footer>
    </section>
  );
}
