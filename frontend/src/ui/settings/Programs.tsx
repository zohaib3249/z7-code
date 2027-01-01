import { useEffect, useState } from "react";
import type { ProgramRow, ProgramsView } from "../../../../shared/computer.ts";
import { programText, shownPrograms, VOLUMES, volumeName, type Which, WHICH } from "../../logic/programs.ts";
import { choices } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { Row, Section } from "./bits.tsx";

const FEW = 12;
const STEP = 40;

/** What runs on this computer, and what the user can do with it, also from the phone. */
export function ProgramsSection({ client }: { client: WsClient }) {
  const { data: v, error, refresh } = useAnswer(client, "mac.running", {}, ["computer"]);
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  return (
    <>
      <Controls client={client} volume={v?.volume ?? null} refresh={refresh} />
      <Running client={client} rows={v?.programs ?? null} windows={v?.windows === true} error={error} refresh={refresh} />
    </>
  );
}

function Controls({ client, volume, refresh }: { client: WsClient; volume: ProgramsView["volume"]; refresh: () => void }) {
  const apps = useAnswer(client, "mac.apps", {}, []);
  const [opening, sound, rest] = [useAction({ again: true }), useAction({ again: true }), useAction({ again: true })];
  const [said, setSaid] = useState<string | null>(null);
  const [sleeping, setSleeping] = useState(false);
  const open = (path: string) =>
    void opening.run(async () => {
      setSaid(null);
      setSaid((await client.request("mac.open", { path })).said);
      refresh();
    });
  const set = (level: number, muted: boolean) => void sound.run(async () => (await client.request("mac.volume", { level, muted }), refresh()));
  return (
    <Section title="Controls" about="They work here and from your phone.">
      <Row title="Open an app" about="It opens on the computer’s screen" below={<><ErrorText>{opening.error ?? apps.error}</ErrorText><p role="status" className="mt-1 text-sm text-quiet empty:hidden">{said}</p></>}>
        <Select aria-label="Open an app" className="text-sm" value="" disabled={!apps.data || opening.phase !== "ready"} onPick={open} options={(apps.data ?? []).map((a) => ({ value: a.path, label: a.name }))}>
          {opening.phase === "ready" ? "Pick an app" : "Opening…"}
        </Select>
      </Row>
      {volume && (
        <Row title="Volume" about={volume.muted ? "The sound is off" : `${volume.level}%`} below={<ErrorText>{sound.error}</ErrorText>}>
          <Select aria-label="Volume" className="text-sm" value={volume.muted ? "off" : volumeName(volume.level)} disabled={sound.phase !== "ready"} onPick={(p) => (p === "off" ? set(volume.level, true) : set(Number(p), false))} options={choices(VOLUMES)} />
        </Row>
      )}
      <Row title="Display" about="Goes dark, and agents work on. Moving the mouse brings it back" below={<ErrorText>{rest.error}</ErrorText>}>
        <Button disabled={rest.phase !== "ready"} onClick={() => void rest.run(() => client.request("mac.rest", { what: "display" }))}>Switch off</Button>
      </Row>
      <Row title="Sleep" about="Agents stop, and your phone can’t reach Z7 Code until somebody wakes the computer">
        <Button onClick={() => setSleeping(true)}>Sleep…</Button>
      </Row>
      {sleeping && (
        <Confirm title="Put the computer to sleep?" yes="Sleep now" work={() => client.request("mac.rest", { what: "sleep" })} onClose={() => setSleeping(false)}>
          Agents stop in the middle of their work, and you can’t wake the computer from your phone.
        </Confirm>
      )}
    </Section>
  );
}

function Running({ client, rows, windows, error, refresh }: { client: WsClient; rows: ProgramRow[] | null; windows: boolean; error: string | null; refresh: () => void }) {
  const [which, setWhich] = useState<Which>("app");
  const [find, setFind] = useState("");
  /** How many are shown. */
  const [most, setMost] = useState(FEW);
  const [ending, setEnding] = useState<{ row: ProgramRow; force: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const found = rows && shownPrograms(rows, which, find);
  const shown = found?.slice(0, most);
  return (
    <Section title="Running now" about={`Apps and background services on this computer. What belongs to ${windows ? "Windows" : "macOS"} itself is left out.`}>
      <div className="flex flex-wrap items-center gap-2 py-3">
        <Select aria-label="What to show" className="text-sm" value={which} onPick={(w) => (setWhich(w), setMost(FEW))} options={choices(WHICH)} />
        <TextField type="search" aria-label="Search what runs" placeholder="Name or port" value={find} onChange={(e) => setFind(e.target.value)} className="min-w-0 flex-[1_1_160px]" />
      </div>
      <p role="status" className="pb-3 text-sm text-quiet empty:hidden">{said}</p>
      {!shown && <Row title={error ? "It could not be read" : "Looking…"} below={<ErrorText>{error}</ErrorText>} />}
      {shown?.length === 0 && <Row title="Nothing found" about="Try another word, or show everything." />}
      {shown?.map((r) => (
        <Row key={r.id} title={r.name} about={<><span className="tabular-nums">{programText(r)}</span>{r.locked && <p>{r.locked}</p>}</>}>
          {r.locked === null && (
            <Menu
              label={`More for ${r.name}`}
              className="pointer-coarse:size-10"
              items={[
                { text: r.service ? "Stop" : "Quit", onPick: () => setEnding({ row: r, force: false }) },
                { text: "Force quit", tone: "bad", onPick: () => setEnding({ row: r, force: true }) },
              ]}
            />
          )}
        </Row>
      ))}
      {found && shown && found.length > shown.length && (
        <div className="border-t border-line py-2">
          <Button look="quiet" className="-ml-3" onClick={() => setMost(most + STEP)}>{found.length - most <= STEP ? `Show ${found.length - most} more` : `Show more (${found.length - most} left)`}</Button>
        </div>
      )}
      {ending && <End client={client} {...ending} onClose={() => setEnding(null)} onSaid={(text) => (setSaid(text), refresh())} />}
    </Section>
  );
}

function End({ client, row, force, onClose, onSaid }: { client: WsClient; row: ProgramRow; force: boolean; onClose: () => void; onSaid: (text: string) => void }) {
  const word = force ? "Force quit" : row.service ? "Stop" : "Quit";
  return (
    <Confirm title={`${word} ${row.name}?`} yes={word} look={force ? "bad" : "main"} work={async () => onSaid((await client.request("mac.end", { id: row.id, force })).said)} onClose={onClose}>
      {force ? "It ends at once. What is not saved in it is lost." : row.service ? "What uses it stops working. It starts again when you next sign in to this computer." : row.kind === "app" ? "If something is not saved, it asks about that on the computer’s screen." : "What uses it stops working until it is started again."}
    </Confirm>
  );
}
