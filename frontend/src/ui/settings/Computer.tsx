import { useEffect, useState } from "react";
import type { Settings } from "../../../../shared/protocol.ts";
import { asleep, AWAKE, awakeText, batteryText, LID_CLOSED, LID_CLOSED_WINDOWS, lidText, networkText } from "../../logic/computer.ts";
import { plainError } from "../../logic/errors.ts";
import { choices } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, Switch } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { CheckRow, NumberRow, Row, Section, useSave } from "./bits.tsx";
import { UseSections } from "./Use.tsx";

const USUAL_MARK = 15;
const Said = ({ text, bad }: { text: string; bad: boolean }) => <span className={bad ? "text-ask" : ""}>{text}</span>;

/** What is in use, and sleep, battery and internet. */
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
    <>
    <UseSections client={client} now={v ?? null} onCopies={onCopies} />
    <Section title="Sleep, battery and internet">
      {!v ? (
        <Row title={error ? "It could not be read" : "Looking…"} below={<ErrorText>{error}</ErrorText>} />
      ) : (
        <>
          <Row
            title="Keep this computer awake"
            about={<Said text={awakeText(v, settings.stayAwake)} bad={v.awake.problem !== null} />}
            below={
              <>
                {awake.says}
                <p className="mt-1.5 max-w-[62ch] text-sm text-quiet">{asleep(v.awake.lid?.on === true, v.windows === true)}</p>
              </>
            }
          >
            <Select aria-label="Keep this computer awake" className="text-sm" value={settings.stayAwake} disabled={awake.busy} onPick={(stayAwake) => void awake.save({ stayAwake })} options={choices(AWAKE)} />
          </Row>
          {settings.stayAwake !== "never" && <CheckRow title="Keep the display on too" about={`Off: it goes dark as set in ${v.windows ? "the power settings of Windows" : "System Settings"}, and agents work on`} on={settings.displayToo} saver={display} onChange={(displayToo) => void display.save({ displayToo })} />}
          {settings.stayAwake !== "never" && v.battery && v.awake.lid && <LidRow client={client} lid={v.awake.lid} windows={v.windows === true} />}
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
        </>
      )}
    </Section>
    </>
  );
}

function LidRow({ client, lid, windows }: { client: WsClient; lid: { on: boolean; problem: string | null }; windows: boolean }) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const turn = async (on: boolean) => {
    setState({ busy: true, error: null });
    const error = await client.request("computer.lid", { on }).then(() => null, plainError);
    setState({ busy: false, error });
  };
  return (
    <Row
      title="Keep working with the lid closed"
      about={<Said text={state.busy && !lid.on && !windows ? "macOS asks for your password in a window on this computer" : lidText(lid, windows)} bad={lid.problem !== null} />}
      below={
        <>
          <ErrorText>{state.error}</ErrorText>
          {lid.on && <p className="mt-1.5 max-w-[62ch] text-sm text-quiet">{windows ? LID_CLOSED_WINDOWS : LID_CLOSED}</p>}
        </>
      }
    >
      <Switch on={lid.on} label="Keep working with the lid closed" disabled={state.busy} onChange={(on) => void turn(on)} />
    </Row>
  );
}
