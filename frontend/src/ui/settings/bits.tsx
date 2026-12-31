import { useId, useState, type ReactNode } from "react";
import type { MethodParams, MethodResult } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, Switch, TextField } from "../bits.tsx";

/** Settings that belong together, in one box. `alone` = the page has the same name, so it is not said twice. */
export function Section({ title, about, alone = false, children }: { title: string; about?: ReactNode; alone?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title}>
      {!alone && (
        <header className="px-1 pb-2">
          <h2 className="font-medium">{title}</h2>
          {about && <p className="text-sm text-quiet">{about}</p>}
        </header>
      )}
      <div className="rounded-lg border border-line bg-card px-4 *:first:border-t-0">{children}</div>
    </section>
  );
}

/** A field to search in, or a button for more, as a row of a box. Nothing when there is none. */
export const PartRow = ({ children }: { children: ReactNode }) => children && <div className="border-t border-line py-2">{children}</div>;

/** A setting: its name, a line about it, and the control at the end. */
export function Row({ title, about, children, below }: { title: string; about?: ReactNode; children?: ReactNode; below?: ReactNode }) {
  return (
    <div className="border-t border-line py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_200px]">
          <p>{title}</p>
          {about && <div className="text-sm text-quiet [overflow-wrap:anywhere]">{about}</div>}
        </div>
        {children}
      </div>
      {below}
    </div>
  );
}

export interface Saver {
  /** Saved at once. True when it worked. */
  save(patch: MethodParams<"settings.update">["patch"]): Promise<boolean>;
  /** Forget what it said. */
  clear(): void;
  busy: boolean;
  /** The error, or what the user should know about the change. */
  says: ReactNode;
}

/** For one setting; what it says stands below that setting. */
export function useSave(client: WsClient): Saver {
  const [state, setState] = useState<{ busy: boolean; error: string | null; notes: string[] }>({ busy: false, error: null, notes: [] });
  return {
    clear: () => setState({ busy: false, error: null, notes: [] }),
    busy: state.busy,
    says: (
      <>
        <ErrorText>{state.error}</ErrorText>
        {state.notes.length > 0 && (
          <p role="status" className="mt-1 text-sm text-ask">
            {state.notes.join(" ")}
          </p>
        )}
      </>
    ),
    save: async (patch) => {
      setState({ busy: true, error: null, notes: [] });
      try {
        const { notes }: MethodResult<"settings.update"> = await client.request("settings.update", { patch });
        setState({ busy: false, error: null, notes });
        return true;
      } catch (err) {
        setState({ busy: false, error: plainError(err), notes: [] });
        return false;
      }
    },
  };
}

export function CheckRow({ title, about, on, onChange, saver, fixed = false }: { /** Another setting decides it now. */ fixed?: boolean; title: string; about?: ReactNode; on: boolean; onChange: (on: boolean) => void; saver: Saver }) {
  return (
    <Row title={title} about={about} below={saver.says}>
      <Switch on={on} label={title} disabled={saver.busy || fixed} onChange={onChange} />
    </Row>
  );
}

/** Saved when the user leaves the field or presses Enter. Escape brings the old one back. `value` null = off, there is no field. `end` stands after it. */
export function NumberRow({ title, about, value, unit, end, onSave, saver }: { title: string; about?: ReactNode; value: number | null; unit?: string; end?: ReactNode; onSave: (value: number) => Promise<boolean>; saver: Saver }) {
  const [typed, setTyped] = useState<string | null>(null);
  const id = useId();
  const save = async () => {
    if (typed === null) return;
    const next = Number(typed.trim().replace(",", "."));
    if (typed.trim() !== "" && next === value) return setTyped(null);
    // What was refused stays, with the reason below it.
    if (await onSave(typed.trim() === "" ? Number.NaN : next)) setTyped(null);
  };
  return (
    <Row title={title} about={about} below={saver.says}>
      <div className="flex items-center gap-4">
      {value !== null && <TextField
        id={id}
        aria-label={title}
        inputMode="decimal"
        autoComplete="off"
        value={typed ?? String(value)}
        onChange={(e) => {
          setTyped(e.target.value);
          saver.clear();
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
          if (e.key !== "Escape") return;
          setTyped(null);
          saver.clear();
        }}
        className="w-[84px] text-right tabular-nums"
      />}
      {value !== null && unit && <span aria-hidden className="-ml-2 text-sm text-quiet">{unit}</span>}
      {end}
      </div>
    </Row>
  );
}
