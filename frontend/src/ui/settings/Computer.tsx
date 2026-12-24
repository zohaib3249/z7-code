import { useEffect } from "react";
import type { Settings } from "../../../../shared/protocol.ts";
import { sizeText } from "../../logic/artifacts.ts";
import { ASLEEP, AWAKE, awakeText, batteryText, biggest, diskText, memoryText, networkText } from "../../logic/computer.ts";
import { choices } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Switch } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { CheckRow, NumberRow, Row, Section, useSave } from "./bits.tsx";

const USUAL_MARK = 15;
const Said = ({ text, bad }: { text: string; bad: boolean }) => <span className={bad ? "text-ask" : ""}>{text}</span>;

/** Sleep, battery, internet, disk and memory. */
export function ComputerSection({ client, settings, onCopies }: { client: WsClient; settings: Settings; onCopies: () => void }) {
  const { data: v, error, refresh } = useAnswer(client, "computer.get", {}, ["computer", "settings"]);
  const [awake, display, battery] = [useSave(client), useSave(client), useSave(client)];
  // The numbers age while the page is open.
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);
  const mark = settings.stopAtBattery;
  return (
    <Section title="This computer" alone>
      {!v ? (
        <Row title={error ? "It could not be read" : "Looking…"} below={<ErrorText>{error}</ErrorText>} />
      ) : (
        <>
          <Row
            title="Keep this Mac awake"
            about={<Said text={awakeText(v, settings.stayAwake)} bad={v.awake.problem !== null} />}
            below={
              <>
                {awake.says}
                <p className="mt-1.5 max-w-[62ch] text-sm text-quiet">{ASLEEP}</p>
              </>
            }
          >
            <Select aria-label="Keep this Mac awake" className="text-sm" value={settings.stayAwake} disabled={awake.busy} onPick={(stayAwake) => void awake.save({ stayAwake })} options={choices(AWAKE)} />
          </Row>
          {settings.stayAwake !== "never" && <CheckRow title="Keep the display on too" about="Off: it goes dark as set in System Settings, and agents work on" on={settings.displayToo} saver={display} onChange={(displayToo) => void display.save({ displayToo })} />}
          {v.battery && (
            <NumberRow
              title="On battery, stop agents below"
              about={
                <>
                  <p>{batteryText(v)}</p>
                  <p>{mark === null ? "Off: agents work until the battery is empty" : "They stop after the step they are at, and go on by themselves on power"}</p>
                </>
              }
              value={mark}
              unit="%"
              saver={battery}
              onSave={(stopAtBattery) => battery.save({ stopAtBattery })}
              end={<Switch on={mark !== null} label="On battery, stop agents below" disabled={battery.busy} onChange={(on) => void battery.save({ stopAtBattery: on ? USUAL_MARK : null })} />}
            />
          )}
          <Row title="Internet" about={<Said {...networkText(v)} />} />
          {v.disk && (
            <Row title="Disk" about={<Said {...diskText(v.disk)} />} below={v.disk.level !== "ok" && <Biggest client={client} />}>
              {v.disk.level !== "ok" && (
                <Button look="quiet" className="max-md:-ml-3 md:-mr-3" onClick={onCopies}>
                  Show copies of repos
                </Button>
              )}
            </Row>
          )}
          {v.memory && <Row title="Memory" about={<Said {...memoryText(v.memory)} />} />}
        </>
      )}
    </Section>
  );
}

function Biggest({ client }: { client: WsClient }) {
  const { data } = useAnswer(client, "copies.list", {}, ["copies"]);
  if (!data) return null;
  const rows = biggest(data.copies);
  if (rows.length === 0) return <p className="mt-1.5 text-sm text-quiet">{data.measuring ? "Measuring the copies of repos…" : "No copy of a repo can go right now. Emptying the Trash and Downloads helps."}</p>;
  return (
    <div className="mt-1.5 text-sm">
      <p className="text-quiet">Copies no agent needs now that take the most:</p>
      <ul>
        {rows.map((c) => (
          <li key={c.path} className="flex justify-between gap-4 pt-0.5">
            <span className="min-w-0 truncate">
              {c.repo}, {c.chats[0]?.title ?? c.branch ?? "no chat uses it"}
            </span>
            <span className="shrink-0 tabular-nums">{sizeText(c.bytes!)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
