import { useState, type FormEvent, type ReactNode } from "react";
import { API_KINDS, type ApiConnection, type ApiFields, type ApiKind, type ApiModel, serviceOf, SERVICES } from "../../../../shared/apiModels.ts";
import type { ProviderView } from "../../../../shared/providers.ts";
import { plainError } from "../../logic/errors.ts";
import { choices } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Menu, Switch, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { Row, Section } from "./bits.tsx";

const field = "flex min-w-0 flex-col gap-1.5 text-sm text-quiet";
/** With more than this many the user picks what to have in chats. */
const ALL_UP_TO = 12;
const FILTER_FROM = 8;
/** So many are drawn; the rest is found by typing. */
const SHOWN = 200;

const counted = (n: number) => `${n} ${n === 1 ? "model" : "models"}`;
const hostOf = (url: string) => URL.parse(url)?.host ?? url;

/** Services the user reaches with an API key, and those that run at home. `install` = the step for what runs them. */
export function ApiModelsSection({ client, provider, install }: { client: WsClient; provider: ProviderView | undefined; install: ReactNode }) {
  const all = useAnswer(client, "api.list", {}, ["providers"]);
  const [open, setOpen] = useState<ApiConnection | "new" | null>(null);
  const connections = all.data?.connections ?? [];
  const missing = provider?.state === "missing";
  // When there is something to pick and it still doesn't work, that is not about a service.
  const wrong = provider?.state === "broken" && connections.some((c) => c.on) ? provider.says : null;
  return (
    <Section title="Models with an API key or on this computer" about="They can be picked in every chat, like the others. With a key you pay the service for what you use; what runs on this computer is free.">
      {missing && (
        <div className="flex flex-col gap-3 border-t border-line py-3">
          <p className="text-sm">These models need OpenCode to work in a chat, and it is not on this computer yet. You can add them already.</p>
          {install}
        </div>
      )}
      {wrong && <p className="border-t border-line py-3 text-sm text-bad">{wrong}</p>}
      {connections.map((c) => (
        <ConnectionRow key={c.id} client={client} connection={c} onEdit={() => setOpen(c)} />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-2.5">
        <p className="min-w-0 flex-[1_1_200px] text-sm text-quiet">{connections.length === 0 ? "OpenAI, Anthropic, OpenRouter, Ollama and many more, or one of your own." : "Another service, or a second key for one."}</p>
        <Button look={connections.length === 0 ? "main" : "plain"} onClick={() => setOpen("new")}>
          Add
        </Button>
        <ErrorText>{all.error}</ErrorText>
      </div>
      {open !== null && <ApiDialog client={client} connection={open === "new" ? null : open} onClose={() => setOpen(null)} />}
    </Section>
  );
}

function ConnectionRow({ client, connection: c, onEdit }: { client: WsClient; connection: ApiConnection; onEdit: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const run = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    await work().catch((err: unknown) => setError(plainError(err)));
    setBusy(null);
  };
  const state = busy ?? c.tested?.message ?? null;
  return (
    <Row
      title={c.name}
      about={
        <>
          <p>
            {counted(c.models.length)} · {hostOf(c.url)}
          </p>
          {state && <p className={c.tested?.ok === false && busy === null ? "text-ask" : ""}>{state}</p>}
        </>
      }
      below={
        <>
          <ErrorText>{error}</ErrorText>
          {removing && (
            <Confirm title={`Remove ${c.name}?`} yes="Remove" work={() => client.request("api.remove", { id: c.id })} onClose={() => setRemoving(false)}>
              {`Chats that use its models need another model to go on.${c.hasKey ? " The key is removed from this computer; it stays valid at the service." : ""}`}
            </Confirm>
          )}
        </>
      }
    >
      <Switch on={c.on} label={`Use ${c.name} in chats`} disabled={busy !== null} onChange={(on) => void run("Saving…", () => client.request("api.turn", { id: c.id, on }))} />
      <Menu
        label={`More for ${c.name}`}
        items={[
          { text: "Change", onPick: onEdit },
          { text: "Test", onPick: () => void run("Testing…", () => client.request("api.test", { id: c.id })) },
          { text: "Remove", tone: "bad", onPick: () => setRemoving(true) },
        ]}
      />
    </Row>
  );
}

const fresh = (id: string): ApiFields => {
  const { name, kind, url } = serviceOf(id);
  return { name: id === "other" ? "" : name, service: id, kind, url, key: "" };
};

/** Add or change one: where it is, its key, and which of its models to have in chats. */
function ApiDialog({ client, connection, onClose }: { client: WsClient; connection: ApiConnection | null; onClose: () => void }) {
  const [form, setForm] = useState<ApiFields>(() => (connection ? { name: connection.name, service: connection.service, kind: connection.kind, url: connection.url, key: "" } : fresh("openai")));
  const [models, setModels] = useState<readonly ApiModel[]>(connection?.models ?? []);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(connection?.models.map((m) => m.id)));
  const [busy, setBusy] = useState<"look" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [says, setSays] = useState<string | null>(null);
  /** The list was asked for, or the user goes on without one. */
  const [listed, setListed] = useState(connection !== null);
  const service = serviceOf(form.service);
  const moved = connection !== null && connection.hasKey && form.url.trim() !== connection.url;
  const kept = connection?.hasKey === true && !moved;
  const set = (patch: Partial<ApiFields>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };
  const pickService = (id: string) => {
    setForm(fresh(id));
    setModels([]);
    setPicked(new Set());
    setListed(false);
    setSays(null);
    setError(null);
  };
  const during = async (what: "look" | "save", work: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    await work().catch((err: unknown) => setError(plainError(err)));
    setBusy(null);
  };
  const fields = (): ApiFields => ({ ...form, key: form.key?.trim() ? form.key : null });
  const id = connection?.id ?? null;
  const look = () =>
    during("look", async () => {
      setSays(null);
      const found = await client.request("api.models", { id, fields: fields() });
      // What was typed or picked before stays.
      const before = models.filter((m) => picked.has(m.id) && !found.models.some((f) => f.id === m.id));
      setModels([...before, ...found.models]);
      if (picked.size === 0 && found.models.length <= ALL_UP_TO) setPicked(new Set(found.models.map((m) => m.id)));
      setSays(found.says);
      setListed(true);
    });
  const save = () =>
    during("save", async () => {
      const saved = await client.request("api.save", { id, fields: fields(), models: models.filter((m) => picked.has(m.id)) });
      // What comes out stands in the row.
      void client.request("api.test", { id: saved.id }).catch(() => {});
      onClose();
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void (listed ? save() : look());
  };

  return (
    <Dialog title={connection ? `Change ${connection.name}` : "Add models"} onClose={onClose} className="max-h-[92dvh]">
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        <div className="flex flex-col gap-4 overflow-y-auto p-4">
          {!connection && (
            <div className={field}>
              Service
              <Select aria-label="Service" autoFocus value={form.service} options={SERVICES.map((s) => ({ value: s.id, label: s.name, note: s.key === "no" && s.url !== "" ? "On this computer" : null }))} onPick={pickService} />
            </div>
          )}
          {service.note && <p className="text-sm text-quiet [overflow-wrap:anywhere]">{service.note}</p>}
          <label className={field}>
            Name in the list of models
            <TextField value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="My service" maxLength={40} autoComplete="off" />
          </label>
          <label className={field}>
            Address
            <TextField value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/v1" inputMode="url" spellCheck={false} autoCapitalize="off" autoComplete="off" className="font-mono text-sm" />
          </label>
          {form.service === "other" && (
            <div className={field}>
              How it is talked to
              <Select<ApiKind> aria-label="How it is talked to" value={form.kind} options={choices(API_KINDS)} onPick={(kind) => set({ kind })} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label className={field}>
              {service.key === "yes" ? "API key" : "API key, if it needs one"}
              <TextField type="password" value={form.key ?? ""} onChange={(e) => set({ key: e.target.value })} placeholder={kept ? "Saved. Type a new one to change it" : ""} spellCheck={false} autoComplete="off" className="font-mono text-sm" />
            </label>
            {moved && !form.key && <p className="text-sm text-ask">The address is another one now. Type the key again, so it is only sent where you want it.</p>}
            <p className="text-sm text-quiet">
              The key is kept encrypted on this computer and only sent to this address.{" "}
              {service.keys && (
                <a href={service.keys} target="_blank" rel="noopener noreferrer" className="text-accent underline">
                  Get a key
                </a>
              )}
            </p>
          </div>
          {listed && <Models models={models} picked={picked} says={says} onPick={setPicked} onAdd={(m) => (setModels((all) => (all.some((x) => x.id === m.id) ? all : [m, ...all])), setPicked((p) => new Set(p).add(m.id)))} />}
        </div>
        <footer className="flex flex-col gap-3 border-t border-line p-4">
          <ErrorText>{error}</ErrorText>
          <div className="flex flex-wrap justify-end gap-2">
            {listed ? (
              <Button look="quiet" className="mr-auto" disabled={busy !== null} onClick={() => void look()}>
                {busy === "look" ? "Looking…" : "Get the list again"}
              </Button>
            ) : (
              error !== null && (
                <Button look="quiet" className="mr-auto" onClick={() => setListed(true)}>
                  Type the models myself
                </Button>
              )
            )}
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" look="main" disabled={busy !== null || form.url.trim() === "" || (listed && (picked.size === 0 || form.name.trim() === ""))}>
              {listed ? (busy === "save" ? "Saving…" : "Save") : busy === "look" ? "Looking…" : "Get its models"}
            </Button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}

function Models({ models, picked, says, onPick, onAdd }: { models: readonly ApiModel[]; picked: ReadonlySet<string>; says: string | null; onPick: (picked: ReadonlySet<string>) => void; onAdd: (model: ApiModel) => void }) {
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = models.filter((m) => words.every((w) => m.id.toLowerCase().includes(w)));
  const all = found.length > 0 && found.every((m) => picked.has(m.id));
  const turn = (ids: readonly string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    onPick(next);
  };
  const add = () => {
    if (typed.trim() === "") return;
    onAdd({ id: typed.trim() });
    setTyped("");
  };
  return (
    <section aria-label="Models" className="flex flex-col gap-2 text-sm">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <p>
          Models to have in chats <span className="text-quiet tabular-nums">{picked.size === 0 && models.length > 0 ? "none picked yet" : `${picked.size} of ${models.length}`}</span>
        </p>
        {found.length > 1 && (
          <Button look="quiet" onClick={() => turn(found.map((m) => m.id), !all)}>
            {all ? "Pick none" : words.length > 0 ? "Pick these" : "Pick all"}
          </Button>
        )}
      </div>
      {says && <p className="text-quiet">{says}</p>}
      {/* Enter in here is not for the form around it. */}
      {models.length >= FILTER_FROM && <TextField type="search" aria-label="Filter models" placeholder="Filter models" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />}
      {models.length > 0 && (
        <ul className="max-h-60 divide-y divide-line overflow-y-auto rounded-md border border-line">
          {found.slice(0, SHOWN).map((m) => (
            <li key={m.id}>
              <label className="flex min-h-9 cursor-pointer items-center gap-2 px-3 py-1 hover:bg-hover pointer-coarse:min-h-10">
                <input type="checkbox" className="shrink-0" checked={picked.has(m.id)} onChange={(e) => turn([m.id], e.target.checked)} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{m.id}</span>
              </label>
            </li>
          ))}
          {found.length > SHOWN && <li className="px-3 py-2 text-quiet">{found.length - SHOWN} more. Type a part of the name above to find them.</li>}
          {found.length === 0 && <li className="px-3 py-2 text-quiet">No model with that name.</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <TextField
          aria-label="Name of a model"
          placeholder="Or type the name of a model"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          className="min-w-0 flex-1 font-mono text-sm"
        />
        <Button disabled={typed.trim() === ""} onClick={add}>
          Add
        </Button>
      </div>
    </section>
  );
}
