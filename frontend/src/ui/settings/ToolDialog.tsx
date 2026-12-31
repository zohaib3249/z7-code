import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Project, ToolServer, ToolServerFields } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { emptyTool, fieldsOf, formOf, type ToolForm } from "../../logic/toolForm.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, IconButton, TextField } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { useSearched, useTickedFirst } from "../long.tsx";

const field = "flex min-w-0 flex-col gap-1.5 text-sm text-quiet";
let lastKey = 1000;

/** Add or change one of the user's own tools. After saving it is really tried, and the result stays on screen. */
export function ToolDialog({ client, tool, needs = [], start, projects, onClose }: { client: WsClient; tool: ToolServer | null; /** Values nobody filled in yet. */ needs?: readonly string[]; /** The name and line of one from the team's list. */ start?: { name: string; about: string } | undefined; projects: Project[]; onClose: () => void }) {
  const [form, setForm] = useState<ToolForm>(() => (tool ? formOf(tool, needs) : { ...emptyTool(), ...start }));
  // A new one starts with what its instructions say; from there, or by hand, it goes on to the form.
  const [pasting, setPasting] = useState(tool === null && start === undefined);
  const [open, setOpen] = useState(needs);
  const [id, setId] = useState(tool?.id ?? null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<ToolServer["tested"]>(null);
  const set = (patch: Partial<ToolForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
    setTested(null);
  };
  const agents = useAgentNames(client, form.repos);
  const program = form.kind === "program";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fields = fieldsOf(form);
    if (!fields) return setError("A quote in the command is not closed. Add the missing one.");
    setBusy("save");
    setError(null);
    try {
      const saved = await client.request("tools.save", { id, fields });
      setId(saved.id);
      setForm(formOf(saved));
      setBusy("test");
      setTested((await client.request("tools.test", { id: saved.id })).tested);
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };

  const title = tool ? (needs.length > 0 ? `Finish ${tool.name}` : `Change ${tool.name}`) : "Add an MCP server";
  if (pasting) {
    return (
      <Dialog title={title} onClose={onClose} className="max-h-[90vh] w-[min(40rem,94vw)]!">
        <PasteForm
          client={client}
          onRead={(fields) => {
            const missing = fields.values.flatMap((v) => (v.value === null ? [v.name] : []));
            set(formOf(fields, missing));
            setOpen(missing);
            setPasting(false);
          }}
          onByHand={() => setPasting(false)}
        />
      </Dialog>
    );
  }

  return (
    <Dialog title={title} onClose={onClose} className="max-h-[90vh] w-[min(40rem,94vw)]!">
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        <div className="flex flex-col gap-4 overflow-y-auto p-4">
          {open.length > 0 && !tested && <p className="text-ask">Fill in {open.join(" and ")} below. If you don’t need {open.length === 1 ? "it" : "one of them"}, take it out with the cross.</p>}
          <label className={field}>
            Name
            <TextField autoFocus={!tool && open.length === 0} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="linear" spellCheck={false} autoComplete="off" />
          </label>
          <label className={field}>
            When agents should use it, in one line
            <TextField value={form.about} onChange={(e) => set({ about: e.target.value })} placeholder="Tickets of the design team" autoComplete="off" />
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm text-quiet">What it is</legend>
            <Choice name="kind" on={program} onPick={() => set({ kind: "program" })} text="A program on this computer" />
            <Choice name="kind" on={!program} onPick={() => set({ kind: "address" })} text="A web address" />
          </fieldset>
          {program ? (
            <label className={field}>
              Command that starts it, as its instructions say
              <TextField value={form.line} onChange={(e) => set({ line: e.target.value })} placeholder="npx -y @example/mcp-server" spellCheck={false} autoComplete="off" className="font-mono text-sm" />
            </label>
          ) : (
            <label className={field}>
              Address
              <TextField value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/mcp" spellCheck={false} autoComplete="off" className="font-mono text-sm" />
            </label>
          )}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm text-quiet">{program ? "Values it needs, like an API key" : "Headers it needs, like Authorization"}</legend>
            {form.values.map((v) => {
              const change = (patch: Partial<typeof v>) => set({ values: form.values.map((x) => (x.key === v.key ? { ...x, ...patch } : x)) });
              return (
                <div key={v.key} className="flex flex-wrap items-center gap-2">
                  <TextField aria-label="Name of the value" value={v.name} onChange={(e) => change({ name: e.target.value, kept: false })} placeholder={program ? "API_KEY" : "Authorization"} spellCheck={false} autoComplete="off" className="flex-[1_1_130px] font-mono text-sm" />
                  <TextField
                    aria-label={`Value of ${v.name || "this one"}`}
                    autoFocus={v.name === open[0]}
                    type={v.secret ? "password" : "text"}
                    value={v.value}
                    onChange={(e) => change({ value: e.target.value })}
                    placeholder={v.kept ? "Kept encrypted" : ""}
                    spellCheck={false}
                    autoComplete="off"
                    className="flex-[2_1_150px] font-mono text-sm"
                  />
                  <label className="flex items-center gap-1.5 text-sm text-quiet">
                    <input type="checkbox" checked={v.secret} onChange={(e) => change({ secret: e.target.checked, kept: false })} />
                    Secret
                  </label>
                  <IconButton icon="close" label={`Remove ${v.name || "this value"}`} onClick={() => set({ values: form.values.filter((x) => x.key !== v.key) })} />
                </div>
              );
            })}
            <Button look="quiet" className="self-start -ml-3" onClick={() => set({ values: [...form.values, { key: (lastKey += 1), name: "", value: "", secret: true, kept: false }] })}>
              Add {program ? "a value" : "a header"}
            </Button>
          </fieldset>
          <Limited legend="Repos it is on for" all="Every repo" some="Only these" picked={form.repos} from={projects.map((p) => ({ id: p.id, name: p.title }))} none="No repo is open yet." onChange={(repos) => set({ repos })} />
          <Limited legend="Agents that may use it" all="Every agent" some="Only these" picked={form.agents} from={agents} none="No agent was found." onChange={(names) => set({ agents: names })} />
        </div>
        <footer className="flex flex-col gap-3 border-t border-line p-4">
          <ErrorText>{error}</ErrorText>
          {tested && (
            <div role="status" className="flex flex-col gap-1">
              <p className={tested.ok ? "text-good" : "text-ask"}>{tested.ok ? `Saved. ${tested.message}` : `Saved, but it does not work yet. ${tested.message}`}</p>
              {tested.tools.length > 0 && (
                <details className="text-sm">
                  <summary className="text-quiet">What it can do</summary>
                  <ul className="mt-1 max-h-40 overflow-y-auto">
                    {tested.tools.map((t) => (
                      <li key={t.name} className="[overflow-wrap:anywhere]">
                        <span className="font-mono">{t.name}</span> <span className="text-quiet">{t.about}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>{tested ? "Close" : "Cancel"}</Button>
            <Button type="submit" look="main" disabled={busy !== null || form.name.trim() === ""}>
              {busy === "save" ? "Saving…" : busy === "test" ? "Trying it…" : tested ? "Save and try again" : "Save and try it"}
            </Button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}

/** What was copied from the instructions of a server. With several in it the user picks one. */
function PasteForm({ client, onRead, onByHand }: { client: WsClient; onRead: (fields: ToolServerFields) => void; onByHand: () => void }) {
  const [text, setText] = useState("");
  const [several, setSeveral] = useState<ToolServerFields[]>([]);
  const read = useAction({ again: true });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void read.run(async () => {
      const { tools } = await client.request("tools.read", { text });
      if (tools.length === 1) onRead(tools[0]!);
      else setSeveral(tools);
    });
  };
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4">
      <label className={field}>
        Paste what its instructions say: the settings, the command, or its web address
        <textarea
          autoFocus
          rows={8}
          value={text}
          onChange={(e) => (setText(e.target.value), setSeveral([]))}
          placeholder={'{ "mcpServers": { "linear": { "url": "https://mcp.linear.app/mcp" } } }\n\nnpx -y @example/mcp-server\n\nhttps://example.com/mcp'}
          spellCheck={false}
          className="field max-h-[50vh] resize-y font-mono text-sm"
        />
      </label>
      <ErrorText>{read.error}</ErrorText>
      {several.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-quiet">
          Which one do you want to add?
          {several.map((s) => (
            <Button key={s.name} onClick={() => onRead(s)}>
              {s.name}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button look="quiet" className="-ml-3" onClick={onByHand}>
          Fill in by hand
        </Button>
        <Button type="submit" look="main" disabled={text.trim() === "" || read.phase !== "ready"}>
          Next
        </Button>
      </div>
    </form>
  );
}

const Choice = ({ name, on, onPick, text }: { name: string; on: boolean; onPick: () => void; text: ReactNode }) => (
  <label className="flex items-center gap-2">
    <input type="radio" name={name} checked={on} onChange={onPick} />
    {text}
  </label>
);

/** Everything, or a list to tick. A picked one that is not in the list any more stays, so it is seen. */
function Limited({ legend, all, some, picked, from, none, onChange }: { legend: string; all: string; some: string; picked: string[] | null; from: { id: string; name: string }[]; none: string; onChange: (picked: string[] | null) => void }) {
  const gone = (picked ?? []).filter((id) => !from.some((f) => f.id === id)).map((id) => ({ id, name: "One that is not in the list any more" }));
  const list = useSearched(useTickedFirst([...from, ...gone], (f) => f.id, picked ?? []), (f) => f.name, "Search");
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm text-quiet">{legend}</legend>
      <Choice name={legend} on={picked === null} onPick={() => onChange(null)} text={all} />
      <Choice name={legend} on={picked !== null} onPick={() => onChange(picked ?? [])} text={some} />
      {picked !== null && list.find && <div className="ml-6">{list.find}</div>}
      {picked !== null && (
        <div className="ml-6 flex max-h-44 flex-col gap-1.5 overflow-y-auto">
          {list.shown.map((f) => (
            <label key={f.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={picked.includes(f.id)} onChange={(e) => onChange(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))} />
              {f.name}
            </label>
          ))}
          {list.found.length === 0 && <p className="text-sm text-quiet">{list.find ? "Nothing has these words." : none}</p>}
          {list.more}
        </div>
      )}
    </fieldset>
  );
}

/** The agents for every repo, and those of the picked repos. */
function useAgentNames(client: WsClient, repos: string[] | null): { id: string; name: string }[] {
  const [names, setNames] = useState<{ id: string; name: string }[]>([]);
  const key = JSON.stringify([null, ...(repos ?? [])]);
  useEffect(() => {
    let current = true;
    const places = JSON.parse(key) as (string | null)[];
    void Promise.all(places.map((projectId) => client.request("agents.list", { projectId }).catch(() => null))).then((lists) => {
      if (!current) return;
      const found = new Map<string, string>();
      for (const l of lists) for (const a of l?.agents ?? []) if (a.used) found.set(a.name, a.title);
      setNames([...found].map(([id, name]) => ({ id, name })));
    });
    return () => {
      current = false;
    };
  }, [client, key]);
  return names;
}
