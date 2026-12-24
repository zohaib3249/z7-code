import { useState } from "react";
import type { LimitsView } from "../../../shared/limits.ts";
import type { Settings } from "../../../shared/protocol.ts";
import { markKey, markText, readMark, stopsNow, type MarkKey } from "../logic/limits.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, TextField } from "./bits.tsx";
import { Confirm } from "./Confirm.tsx";
import { useSave } from "./settings/bits.tsx";

/** The percent where all agents stop. It counts once; then the server empties it, and so does the field. */
export function Mark({ client, view, settings, setting, name, now, small = false }: { /** One line with a button; the field comes when it is pressed. */ small?: boolean; client: WsClient; view: LimitsView; settings: Settings; setting: MarkKey; name: string; now: number }) {
  const set = settings[setting];
  const last = view.last.find((l) => markKey(l.why) === setting);
  const saver = useSave(client);
  const [typed, setTyped] = useState<string | null>(null);
  const [writes, setWrites] = useState(!small);
  /** What would stop everything at once is asked first. */
  const [asks, setAsks] = useState<{ text: string; mark: number } | null>(null);
  const isChanged = typed !== null && typed.trim() !== "" && readMark(typed) !== set;
  const done = () => {
    setTyped(null);
    setWrites(!small);
  };
  const store = async (mark: number | null) => {
    if (await saver.save({ [setting]: mark })) done();
  };
  const save = () => {
    if (!isChanged) return;
    const mark = readMark(typed);
    const text = stopsNow(view, { [setting]: mark });
    if (text === null) void store(mark);
    else setAsks({ text, mark });
  };
  if (!writes)
    return (
      <div className="flex min-h-7 items-center justify-between gap-2 text-xs text-quiet">
        <span>{set === null ? "No stop set" : `All agents stop once at ${set}%`}</span>
        <span className="-mr-2 flex">
          {set !== null && (
            <Button look="quiet" className="min-h-7! px-2! text-xs!" aria-label={`Remove the limit at ${set}%`} disabled={saver.busy} onClick={() => void store(null)}>
              Remove
            </Button>
          )}
          <Button look="quiet" className="min-h-7! px-2! text-xs! text-accent!" aria-label={`${set === null ? "Set" : "Change"} where the ${name.replace(/^W/, "w")} stops all agents`} onClick={() => setWrites(true)}>
            {set === null ? "Set limit" : "Change"}
          </Button>
        </span>
      </div>
    );
  return (
    <form
      className={small ? "" : "pt-3"}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-quiet">{small ? "Stop at" : "Stop all agents at"}</span>
          <TextField
            autoFocus={small}
            inputMode="numeric"
            autoComplete="off"
            aria-label={`Stop all agents at this percent of the ${name.replace(/^W/, "w")}`}
            placeholder={small ? "80" : "Not set"}
            value={typed ?? (set === null ? "" : String(set))}
            onChange={(e) => {
              setTyped(e.target.value);
              saver.clear();
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              done();
              saver.clear();
            }}
            className={`${small ? "w-14" : "w-[84px]"} text-right tabular-nums`}
          />
          <span aria-hidden className="text-quiet">
            %
          </span>
        </label>
        {isChanged && (
          <Button type="submit" look="main" disabled={saver.busy}>
            Save
          </Button>
        )}
        {small && !isChanged && (
          <Button look="quiet" onClick={done}>
            Cancel
          </Button>
        )}
        {!small && set !== null && !isChanged && (
          <Button type="button" look="quiet" aria-label={`Remove the limit at ${set}%`} disabled={saver.busy} onClick={() => void store(null)}>
            Remove
          </Button>
        )}
      </div>
      <p role="status" className="text-sm text-quiet *:pt-1.5">
        {!small && (set !== null || last) && <span className="block">{markText(set, last, now)}</span>}
      </p>
      {saver.says}
      {asks && (
        <Confirm title="Stop all agents" yes="Save and stop" work={async () => void (await client.request("settings.update", { patch: { [setting]: asks.mark } }), done())} onClose={() => setAsks(null)}>
          {asks.text}
        </Confirm>
      )}
    </form>
  );
}
