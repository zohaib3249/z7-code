import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { MethodResult } from "../../../../shared/protocol.ts";
import type { HostAsk, Server, ServerFields, SignIn } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Line, Segments } from "../database/ConnectionForm.tsx";
import { useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";

const WAYS: Record<SignIn, string> = { password: "Password", key: "Key file", computer: "Like in my terminal" };

/** What a server shows the first time, or when it shows something else than before. */
export function HostQuestion({ asks, name }: { asks: HostAsk; name: string }) {
  return (
    <div className="flex flex-col gap-3">
      {asks.before === null ? (
        <p>The app has not seen {name} before. It shows this fingerprint. Compare it with the one from your hosting company, or ask who set the server up.</p>
      ) : (
        <p role="alert" className="text-bad">
          {name} shows another fingerprint than before, so the app did not sign in. The server was set up anew, or somebody stands between you and it. Only say yes if you know why it changed.
        </p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-md bg-raised p-3 text-sm">
        <dt className="text-quiet">{asks.before === null ? asks.kind : "Now"}</dt>
        <dd className="font-mono text-xs leading-5 break-all">{asks.fingerprint}</dd>
        {asks.before !== null && (
          <>
            <dt className="text-quiet">Before</dt>
            <dd className="font-mono text-xs leading-5 break-all">{asks.before}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

export function ServerForm({ client, server, first, groups, onSaved, onClose }: { client: WsClient; server: Server | null; /** From an address that has it filled in. */ first: Partial<ServerFields>; groups: readonly string[]; onSaved: (s: Server) => void; onClose: () => void }) {
  const [form, setForm] = useState<ServerFields>(() => server?.fields ?? { name: "", group: "", host: "", port: 22, user: "", signIn: "key", key: null, ...first });
  const [port, setPort] = useState(String(form.port));
  const [secret, setSecret] = useState<string | null>(null);
  const [trust, setTrust] = useState<string | null>(null);
  const [tried, setTried] = useState<MethodResult<"servers.try"> | null>(null);
  const [asks, setAsks] = useState<HostAsk | null>(null);
  const [picking, setPicking] = useState(false);
  const [trying, setTrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useOnce();
  const set = (p: Partial<ServerFields>) => {
    setForm((f) => ({ ...f, ...p }));
    setTried(null);
    setError(null);
    if ("signIn" in p || "key" in p) setSecret(null);
    if ("host" in p) setTrust(null);
  };
  const fields = { ...form, port: Number(port.trim() || 22), name: form.name.trim() || form.host.trim(), key: form.signIn === "key" ? form.key : null };
  const kept = server !== null && server.hasSecret && server.fields.signIn === form.signIn && server.fields.key === form.key;
  const attempt = async (yes: string | null) => {
    setTrying(true);
    setError(null);
    setTried(null);
    setAsks(null);
    try {
      const r = await client.request("servers.try", { id: server?.id ?? null, fields, secret, trust: yes });
      if (r.asks) setAsks(r.asks);
      else setTried(r);
    } catch (err) {
      setError(plainError(err));
    }
    setTrying(false);
  };
  const fix = async () => {
    try {
      await client.request("servers.fixKey", { path: form.key ?? "" });
      await attempt(trust);
    } catch (err) {
      setError(plainError(err));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!asks) save.run(async () => onSaved(await client.request("servers.save", { id: server?.id ?? null, fields, secret, trust })));
  };
  return (
    <Dialog title={server ? `Change ${server.fields.name}` : "New server"} onClose={onClose} className="max-h-[92dvh] w-[min(38rem,94vw)]!">
      <form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4">
          <Line label="Address">
            <div className="flex gap-2">
              <TextField aria-label="Address" autoFocus={!server && !first.host} value={form.host} onChange={(e) => set({ host: e.target.value.trim() })} placeholder="shop.example.com or 192.0.2.10" spellCheck={false} autoComplete="off" className="min-w-0 flex-1 font-mono text-sm!" />
              <TextField aria-label="Port" inputMode="numeric" value={port} onChange={(e) => (setPort(e.target.value.replace(/\D/g, "").slice(0, 5)), set({}))} placeholder="22" autoComplete="off" className="w-20 font-mono text-sm!" />
            </div>
          </Line>
          <Line label="User" hint={form.signIn === "computer" ? "Empty = the one your ssh uses for this address." : undefined}>
            <TextField aria-label="User" value={form.user} onChange={(e) => set({ user: e.target.value.trim() })} placeholder={form.signIn === "computer" ? "" : "ubuntu, ec2-user, root"} spellCheck={false} autoComplete="off" className="font-mono text-sm!" />
          </Line>
          <Line label="Sign in with" hint={form.signIn === "computer" ? "Uses the settings, keys and agent that ssh has on this computer." : undefined}>
            <Segments label="Sign in with" value={form.signIn} all={WAYS} onPick={(signIn) => set({ signIn })} />
          </Line>
          {form.signIn === "key" && (
            <Line label="Key file" hint="The app only remembers where the file is.">
              <div className="flex gap-2">
                <TextField aria-label="Key file" value={form.key ?? ""} onChange={(e) => set({ key: e.target.value || null })} placeholder="~/keys/shop.pem" spellCheck={false} autoComplete="off" className="min-w-0 flex-1 font-mono text-xs!" />
                <Button onClick={() => setPicking(true)}>Pick a file</Button>
              </div>
            </Line>
          )}
          {form.signIn !== "computer" && (
            <Line label={form.signIn === "key" ? "Passphrase" : "Password"} hint={form.signIn === "key" ? "Only if the key has one. Kept encrypted on this computer." : "Kept encrypted on this computer."}>
              <TextField aria-label={form.signIn === "key" ? "Passphrase of the key" : "Password"} type="password" value={secret ?? ""} onChange={(e) => (setSecret(e.target.value || null), setTried(null))} placeholder={kept ? "Unchanged" : ""} autoComplete="new-password" />
            </Line>
          )}
          <div className="border-t border-line" />
          <Line label="Name">
            <TextField aria-label="Name" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={form.host || "Shop, web 1"} autoComplete="off" />
          </Line>
          <Line label="Group">
            <TextField aria-label="Group" list="server-groups" value={form.group} onChange={(e) => set({ group: e.target.value })} placeholder="None" autoComplete="off" />
            <datalist id="server-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Line>
          {asks && (
            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <HostQuestion asks={asks} name={form.name || form.host} />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setAsks(null)}>No, stop</Button>
                <Button look={asks.before === null ? "main" : "bad"} onClick={() => (setTrust(asks.fingerprint), void attempt(asks.fingerprint))}>
                  {asks.before === null ? "It is the right one" : "I know why, go on"}
                </Button>
              </div>
            </div>
          )}
        </div>
        <footer className="flex flex-col gap-2 border-t border-line p-4">
          <ErrorText>{error ?? save.error}</ErrorText>
          {tried && (
            <div className="flex items-start gap-3">
              <p role="status" className={`flex-1 text-sm [overflow-wrap:anywhere] ${tried.ok ? "text-good" : "text-bad"}`}>
                {tried.message}
              </p>
              {tried.keyOpen && <Button onClick={() => void fix()}>Make it private</Button>}
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button className="mr-auto" disabled={trying || form.host === ""} onClick={() => void attempt(trust)}>
              {trying ? "Trying it…" : "Try it"}
            </Button>
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" look="main" disabled={save.busy || trying || asks !== null || form.host === ""}>
              {save.busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </footer>
      </form>
      {picking && <KeyPicker client={client} onClose={() => setPicking(false)} onPick={(key) => (set({ key }), setPicking(false))} />}
    </Dialog>
  );
}

function KeyPicker({ client, onPick, onClose }: { client: WsClient; onPick: (path: string) => void; onClose: () => void }) {
  const [list, setList] = useState<MethodResult<"servers.keyFiles"> | null>(null);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const go = useCallback(
    async (to: string | null) => {
      const mine = ++latest.current;
      setError(null);
      try {
        const next = await client.request("servers.keyFiles", { path: to });
        if (mine === latest.current) (setList(next), setPath(next.path));
      } catch (err) {
        if (mine === latest.current) setError(plainError(err));
      }
    },
    [client],
  );
  useEffect(() => void go(null), [go]);
  const row = "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-10";
  const at = (name: string) => `${list!.path === "/" ? "" : list!.path}/${name}`;
  return (
    <Dialog title="Pick the key file" onClose={onClose} className="h-[min(36rem,90dvh)]">
      <form onSubmit={(e) => (e.preventDefault(), e.stopPropagation(), void go(path.trim() || null))} className="flex gap-2 border-b border-line p-3">
        <TextField aria-label="Folder" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} autoComplete="off" className="flex-1 font-mono text-xs!" />
        <Button type="submit">Go</Button>
        <Button disabled={!list?.parent} onClick={() => list?.parent && void go(list.parent)}>
          Up
        </Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ErrorText>{error}</ErrorText>
        {!list && !error && <p className="p-2 text-sm text-quiet">Loading…</p>}
        {list?.folders.map((f) => (
          <button key={f} type="button" className={`${row} text-quiet`} onClick={() => void go(at(f))}>
            <Icon name="folder" size={14} />
            <span className="truncate">{f}</span>
          </button>
        ))}
        {list?.files.map((f) => (
          <button key={f} type="button" className={row} onClick={() => onPick(at(f))}>
            <Icon name="key" size={14} className="text-quiet" />
            <span className="truncate">{f}</span>
          </button>
        ))}
        {list && list.files.length === 0 && <p className="p-2 text-sm text-quiet">No files in this folder.</p>}
      </div>
    </Dialog>
  );
}
