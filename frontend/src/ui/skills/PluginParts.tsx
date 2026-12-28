import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CommandSaid, FilledSetting, PluginCommand, PluginRow } from "../../../../shared/protocol.ts";
import { mayDo } from "../../logic/library.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Exact, TextField } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What it may do on this computer, in plain words. */
export function MayDo({ of, className = "" }: { of: Parameters<typeof mayDo>[0]; className?: string }) {
  return (
    <ul className={`flex list-disc flex-col gap-1 pl-5 ${className}`}>
      {mayDo(of).map((l) => (
        <li key={l} className="[overflow-wrap:anywhere]">
          {l}
        </li>
      ))}
    </ul>
  );
}

/** The settings a plugin asks for. A secret goes to the Keychain and is never shown again. */
export function PluginSettings({ client, plugin, onClose }: { client: WsClient; plugin: PluginRow; onClose: () => void }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const work = useAction({ again: true });
  const save = (e: FormEvent) => {
    e.preventDefault();
    void work.run(async () => {
      const values = Object.fromEntries(plugin.settings.map((s) => [s.name, typed[s.name] ?? (s.type === "secret" ? null : (s.value ?? ""))]));
      await client.request("plugins.save", { id: plugin.id, values });
      onClose();
    });
  };
  return (
    <Dialog title={`Settings of ${plugin.title}`} onClose={onClose} className="max-h-[90vh]">
      <form onSubmit={save} className="flex min-h-0 flex-col">
        <div className="flex flex-col gap-4 overflow-y-auto p-4">
          {plugin.settings.map((s, i) => (
            <Setting key={s.name} setting={s} first={i === 0} value={typed[s.name]} onChange={(v) => setTyped((t) => ({ ...t, [s.name]: v }))} />
          ))}
        </div>
        <footer className="flex flex-col gap-3 border-t border-line p-4">
          <ErrorText>{work.error}</ErrorText>
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" look="main" disabled={work.phase !== "ready"}>
              {work.phase === "ready" ? "Save" : "Saving…"}
            </Button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}

function Setting({ setting: s, first, value, onChange }: { setting: FilledSetting; first: boolean; value: string | undefined; onChange: (value: string) => void }) {
  const about = [s.about, s.optional ? "Can stay empty." : ""].filter(Boolean).join(" ");
  if (s.type === "yesno")
    return (
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={(value ?? s.value) === "true"} onChange={(e) => onChange(String(e.target.checked))} />
        <span className="flex flex-col">
          {s.title}
          {s.about && <span className="text-sm text-quiet">{s.about}</span>}
        </span>
      </label>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm text-quiet">{s.title}</span>
      {s.type === "pick" ? (
        <Select aria-label={s.title} className="w-full" value={value ?? s.value ?? ""} onPick={onChange} options={[...(s.optional ? [{ value: "", label: "Nothing" }] : []), ...s.options.map((o) => ({ value: o, label: o }))]} />
      ) : (
        <div className="flex items-center gap-2">
          <TextField aria-label={s.title} autoFocus={first} type={s.type === "secret" ? "password" : "text"} value={value ?? s.value ?? ""} placeholder={s.kept && value === undefined ? "Kept in the Keychain" : ""} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" className="min-w-0 flex-1" />
          {s.kept && value !== "" && <Button onClick={() => onChange("")}>Take out</Button>}
        </div>
      )}
      {s.kept && value === "" && <span className="text-sm text-ask">It is taken out of the Keychain when you save.</span>}
      {about && <span className="text-sm text-quiet">{about}</span>}
    </div>
  );
}

const ENDS: Record<CommandSaid["how"], { text: string; tone: string }> = {
  done: { text: "Done.", tone: "text-good" },
  failed: { text: "It did not work. What it said is below.", tone: "text-bad" },
  stopped: { text: "You stopped it. What it did until then stays.", tone: "text-quiet" },
  late: { text: "It took too long and was ended. What it did until then stays.", tone: "text-ask" },
};

/** Runs a command of a plugin and shows what it said. `chat` null = from Settings, without a folder. */
export function RunCommand({ client, plugin, command, chat, start, onUse, onClose }: { client: WsClient; plugin: Pick<PluginRow, "id" | "title">; command: PluginCommand; chat: string | null; /** What stands after its name already. Null = ask first. */ start: string | null; /** Puts the output into the message. */ onUse?: (output: string) => void; onClose: () => void }) {
  const [text, setText] = useState(start ?? "");
  const [said, setSaid] = useState<CommandSaid | null>(null);
  const work = useAction({ again: true });
  const id = useRef("");
  const busy = work.phase !== "ready";
  const run = () =>
    void work.run(async () => {
      setSaid(null);
      id.current = crypto.randomUUID();
      setSaid(await client.request("plugins.run", { id: plugin.id, command: command.name, text, threadId: chat, run: id.current }));
    });
  const stop = () => void client.request("plugins.stop", { run: id.current }).catch(() => {});
  const began = useRef(false);
  useEffect(() => {
    if (began.current || (command.takes !== null && start === null)) return;
    began.current = true;
    run();
  });
  const close = () => {
    if (busy) stop();
    onClose();
  };
  return (
    <Dialog title={`/${command.name}`} onClose={close} className="max-h-[90vh] w-[min(42rem,94vw)]!">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) run();
        }}
        className="flex min-h-0 flex-col gap-3 p-4"
      >
        <p className="text-sm text-quiet">
          {command.about} From the plugin {plugin.title}.{chat === null && ` Here it runs in an empty folder. To run it in a repo, write /${command.name} in a chat.`}
        </p>
        {command.takes !== null && (
          <label className="flex flex-col gap-1.5 text-sm text-quiet">
            {command.takes}
            <TextField autoFocus value={text} disabled={busy} onChange={(e) => setText(e.target.value)} autoComplete="off" />
          </label>
        )}
        <ErrorText>{work.error}</ErrorText>
        {busy && <p role="status" className="text-sm text-quiet">Running…</p>}
        {said && (
          <>
            <p role="status" className={`text-sm ${ENDS[said.how].tone}`}>{ENDS[said.how].text}</p>
            {said.output === "" ? <p className="text-sm text-quiet">It said nothing.</p> : <Exact className="min-h-0 overflow-y-auto">{said.output}</Exact>}
          </>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {busy ? (
            <Button onClick={stop}>Stop</Button>
          ) : (
            <>
              {said && said.output !== "" && onUse && <Button onClick={() => (onUse(said.output), onClose())}>Put it in the message</Button>}
              <Button type="submit" look={said ? "plain" : "main"}>
                {said ? "Run again" : "Run"}
              </Button>
              {said && (
                <Button look="main" onClick={onClose}>
                  Close
                </Button>
              )}
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}
