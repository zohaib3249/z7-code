import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { DbCheck, DbConnection, DbRun, DbTask } from "../../../../shared/database.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, Dialog, ErrorText, Exact, TextField } from "../bits.tsx";
import { Stage } from "./desk.tsx";

/** The answer to a question: its token, and on prod the name of the connection as the user typed it. */
export interface Yes { yes: string | null; typed?: string }

export interface WayOn { text: string; button: string; go: () => Promise<void> }

export interface Ask {
  title: string;
  connection: DbConnection;
  database: string | null;
  /** Sent without a yes first: then only the statements come back. Goes along as it is with each request. */
  send: (yes: Yes) => Promise<DbRun>;
  /** It ran and nothing went wrong. */
  onDone?: () => void;
  /** Something about it that prevents a mistake. */
  note?: string;
  /** When it went wrong: why in better words, and what helps instead of trying the same again. Null = nothing special. */
  wayOn?: () => Promise<WayOn | null>;
}
export const manage = (connection: DbConnection, database: string | null, task: DbTask, ask: Omit<Ask, "connection" | "database" | "send">, request: (p: { id: string; database: string | null; task: DbTask } & Yes) => Promise<DbRun>): Ask => ({ connection, database, send: (yes) => request({ id: connection.id, database, task, ...yes }), ...ask });

const DOES: Record<DbCheck["does"], string> = { reads: "Only reads", rows: "Changes rows", structure: "Changes how the database is built", unknown: "It can’t be told what this does, so it counts as a change" };

/** The statements, what they do, and yes or no. For prod the name is typed. */
export function Statements({ title, connection, database, checks, note, error, busy, wayOn, onYes, onNo }: { title: string; connection: DbConnection; database: string | null; checks: readonly DbCheck[]; note?: string; error?: string | null; busy?: boolean; /** In place of yes. */ wayOn?: { button: string; onGo: () => void } | null; onYes: (typed?: string) => void; onNo: () => void }) {
  const { name, stage } = connection.fields;
  const [typed, setTyped] = useState("");
  const id = useId();
  const prod = stage === "prod";
  // Return right after asking must not run what is to be looked at twice.
  const careful = prod || checks.some((c) => c.warning);
  const may = (!prod || typed.trim() === name) && !busy;
  return (
    <Dialog title={title} onClose={onNo} className="max-h-[90dvh] w-[min(44rem,94vw)]!">
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (may && !wayOn) onYes(prod ? typed.trim() : undefined);
        }}
      >
        <p className="flex flex-wrap items-baseline gap-x-2 border-b border-line px-4 py-2 text-sm">
          <span className="text-quiet">Runs on</span> <strong>{name}</strong> <Stage stage={stage} /> {database && <span className="text-quiet">database {database}</span>}
        </p>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {checks.slice(0, 200).map((c, i) => (
            <section key={i} className="flex flex-col gap-1.5">
              <Exact>{c.sql}</Exact>
              <p className="text-sm text-quiet">{DOES[c.does]}</p>
              {c.warning && <p className="text-sm font-medium text-ask">{c.warning}</p>}
            </section>
          ))}
          {checks.length > 200 && <p className="text-sm text-quiet">And {checks.length - 200} more like these.</p>}
          {note && <p className="text-sm">{note}</p>}
        </div>
        <footer className="flex flex-col gap-3 border-t border-line p-4">
          <ErrorText>{error}</ErrorText>
          {prod && !wayOn && (
            <label htmlFor={id} className="flex flex-col gap-1.5 text-sm">
              <span>
                This is a <span className="text-ask">prod</span> database. Type <strong className="select-all">{name}</strong> to run it.
              </span>
              <TextField id={id} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button autoFocus={careful && !prod} onClick={onNo}>
              {wayOn ? "Close" : "Don’t"}
            </Button>
            {wayOn ? (
              <Button key="way" look="main" autoFocus disabled={busy} onClick={wayOn.onGo}>
                {busy ? "Loading…" : wayOn.button}
              </Button>
            ) : (
              <Button key="yes" type="submit" look="main" autoFocus={!careful} disabled={!may}>
                {busy ? "Running…" : "Run it"}
              </Button>
            )}
          </div>
        </footer>
      </form>
    </Dialog>
  );
}

/** Asks for the statements of something, shows them, and runs them after a yes. */
export function Approve({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [state, setState] = useState<{ checks: DbCheck[]; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [wayOn, setWayOn] = useState<WayOn | null>(null);
  const started = useRef(false);
  const step = useCallback(
    async (yes: string | null, typed?: string) => {
      setBusy(true);
      setError(null);
      try {
        const run = await ask.send({ yes, ...(typed !== undefined && { typed }) });
        if (run.state === "asks") {
          setState({ checks: run.checks, token: run.token });
          if (yes !== null) setError("This waited for too long, so nothing ran. Look at it once more and press again.");
        }
        else if (run.state === "refused") setError(run.message);
        else if (run.state === "ended") {
          const bad = run.parts.find((p) => p.kind === "error");
          if (bad?.kind === "error") {
            const way = (await ask.wayOn?.().catch(() => null)) ?? null;
            setWayOn(way);
            setError(way?.text ?? [bad.message, bad.hint, run.parts.length > 1 ? "Nothing was changed." : ""].filter(Boolean).join(" "));
          } else {
            ask.onDone?.();
            onClose();
            return;
          }
        }
      } catch (err) {
        setError(plainError(err));
      }
      setBusy(false);
    },
    [ask, onClose],
  );
  const go = async () => {
    setBusy(true);
    try {
      await wayOn!.go();
      onClose();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void step(null);
  }, [step]);
  if (state) return <Statements title={ask.title} connection={ask.connection} database={ask.database} checks={state.checks} note={ask.note} error={error} busy={busy} wayOn={wayOn && { button: wayOn.button, onGo: () => void go() }} onNo={onClose} onYes={(typed) => void step(state.token, typed)} />;
  if (!error) return null; // the statements are there in a moment
  return (
    <Dialog title={ask.title} onClose={onClose}>
      <div className="flex flex-col gap-4 p-4">
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={() => void step(null)} disabled={busy}>
            Try again
          </Button>
          <Button look="main" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
