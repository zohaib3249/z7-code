import { useState } from "react";
import type { Settings } from "../../../../backend/src/settings/types.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";
import { CheckRow, Section, useSave } from "./bits.tsx";

/** How far agents are held back. Turning one on asks first, turning it off counts at once. */
export function FreeSection({ client, settings }: { client: WsClient; settings: Settings }) {
  const passwords = useSave(client);
  const all = useSave(client);
  const quiet = useSave(client);
  const [asks, setAsks] = useState<"seeSecrets" | "allowAll" | null>(null);
  const turn = (key: "seeSecrets" | "allowAll", on: boolean) => (on ? setAsks(key) : void (key === "allowAll" ? all : passwords).save({ [key]: false }));
  return (
    <Section title="What agents may do">
      <CheckRow
        title="Agents may see passwords"
        about={settings.allowAll ? "On as long as agents may do everything" : settings.seeSecrets ? "They can open files like .env and see what is in them" : "Off: they can’t open files like .env, and passwords the app knows show to them as “(hidden)”"}
        on={settings.seeSecrets || settings.allowAll}
        fixed={settings.allowAll}
        saver={passwords}
        onChange={(on) => turn("seeSecrets", on)}
      />
      <CheckRow
        title="Agents may do everything"
        about={settings.allowAll ? <span className="text-ask">Nothing is asked or stopped in any chat. Your guardrails and the choices on the page Servers don’t count.</span> : "Off: your guardrails hold, and agents ask you before what matters"}
        on={settings.allowAll}
        saver={all}
        onChange={(on) => turn("allowAll", on)}
      />
      <CheckRow
        title="Agents don’t ask questions"
        about={settings.noQuestions ? `They decide everything themselves, get help from another agent when it is hard, and tell you at the end what they decided. ${settings.allowAll ? "" : "What needs your OK is left out. "}Your limits and “Stop for me” still count.` : "Off: they ask you when something is open that only you know, and wait for your answer"}
        on={settings.noQuestions}
        saver={quiet}
        onChange={(on) => void quiet.save({ noQuestions: on })}
      />
      {asks === "seeSecrets" && (
        <Confirm title="Let agents see passwords?" yes="Let them see passwords" work={() => client.request("settings.update", { patch: { seeSecrets: true } })} onClose={() => setAsks(null)}>
          <p>Agents can then open files with passwords and keys in every chat. What they read is sent to the company behind the model you use, and stays in the chat.</p>
        </Confirm>
      )}
      {asks === "allowAll" && (
        <Confirm title="Let agents do everything?" yes="Allow everything" work={() => client.request("settings.update", { patch: { allowAll: true } })} onClose={() => setAsks(null)}>
          <div className="flex flex-col gap-3">
            <p>No agent asks you any more, in every chat. They can delete files, push to main, change your servers and clusters, and read passwords.</p>
            <p className="text-sm text-quiet">Still held: chats you set to only look, your limits, and the saved sign-ins and data of Z7 Code itself. It counts from the next message in each chat.</p>
          </div>
        </Confirm>
      )}
    </Section>
  );
}
