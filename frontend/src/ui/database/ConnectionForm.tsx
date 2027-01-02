import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FocusEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { DbConnection, DbKind, KubeTarget, KubeVariable } from "../../../../shared/database.ts";
import type { MethodName, MethodParams, MethodResult } from "../../../../shared/protocol.ts";
import { doubt, ENCRYPTS, fieldsOf, formOf, guessed, kindChoices, MAYS, newForm, PORTS, STAGES, VALUE_NAMES, VALUES, withContext, withoutMissing, withStage, type Form, type ValueName } from "../../logic/database/form.ts";
import { formFound } from "../../logic/database/found.ts";
import { plainError } from "../../logic/errors.ts";
import { choices, type Choice } from "../../logic/pick.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Switch, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { FilePicker } from "./Files.tsx";
import { StepList } from "./State.tsx";
import { FoundList, PickFolder } from "./Found.tsx";

/** One line of the form: the words left, the control right; on a phone below each other. */
export const Line = ({ label, children, hint, bad }: { label: string; children: ReactNode; hint?: ReactNode; bad?: string | false }) => (
  <div role="group" aria-label={label} className="grid gap-x-4 gap-y-1 sm:grid-cols-[120px_minmax(0,1fr)]">
    <span aria-hidden className="pt-1.5 text-sm text-quiet">
      {label}
    </span>
    <div className="flex min-w-0 flex-col gap-1">
      {children}
      {hint && <p className="text-xs text-quiet">{hint}</p>}
      {bad && <p className="text-xs text-bad">{bad}</p>}
    </div>
  </div>
);
export function Segments<V extends string>({ label, value, all, onPick }: { label: string; value: V; all: Record<V, string>; onPick: (v: V) => void }) {
  return (
    <div role="group" aria-label={label} className="segments max-w-full self-start overflow-x-auto">
      {(Object.keys(all) as V[]).map((v) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onPick(v)}>
          {all[v]}
        </button>
      ))}
    </div>
  );
}

/** Asks again when what it is about changes. */
function useLook<M extends MethodName>(client: WsClient, method: M, params: MethodParams<M> | null) {
  const [state, setState] = useState<{ of: string; data: MethodResult<M> | null; error: string | null } | null>(null);
  const [again, setAgain] = useState(0);
  const key = params === null ? null : JSON.stringify(params);
  useEffect(() => {
    if (key === null) return;
    let gone = false;
    setState(null);
    client.request(method, JSON.parse(key) as MethodParams<M>).then(
      (data) => gone || setState({ of: key, data, error: null }),
      (err: unknown) => gone || setState({ of: key, data: null, error: plainError(err) }),
    );
    return () => void (gone = true);
  }, [client, method, key, again]);
  const mine = state?.of === key ? state : null;
  return { data: mine?.data ?? null, error: mine?.error ?? null, busy: key !== null && mine === null, again: () => setAgain((n) => n + 1) };
}
const Problem = ({ error, onAgain }: { error: string | null; onAgain: () => void }) =>
  error && (
    <div className="flex items-start gap-3">
      <div className="flex-1">
        <ErrorText>{error}</ErrorText>
      </div>
      <button type="button" className="shrink-0 text-sm text-accent" onClick={onAgain}>
        Try again
      </button>
    </div>
  );

const OF: Record<KubeTarget["kind"], string> = { service: "Service", deployment: "Deployment", statefulset: "Stateful set", pod: "Pod" };
const MAY_HINT: Record<Form["may"], string> = { read: "The database refuses every change.", ask: "You see each change and say yes before it runs.", change: "Changes run at once. Only what deletes a lot is still shown first." };
const BY = { direct: "Directly", kube: "Through Kubernetes" } as const;
const ENCRYPT_HINT: Record<Form["encrypt"], string> = { auto: "Encrypted when the database can do that. If not, it connects without and says so.", yes: "Does not connect without it.", checked: "Also checks that the certificate is right for this host.", no: "A database that needs it will refuse." };

/** To add or change a connection. The same one in Databases and in Settings. */
export function ConnectionDialog({ client, connection, onSaved, onClose }: { client: WsClient; connection: DbConnection | null; onSaved: (c: DbConnection) => void; onClose: () => void }) {
  const [form, setForm] = useState<Form>(() => (connection ? formOf(connection) : newForm()));
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [lookIn, setLookIn] = useState<{ then: (path: string) => void } | null>(null);
  const byHand = useRef<HTMLHeadingElement>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState<"try" | "save" | null>(null);
  const [tried, setTried] = useState<MethodResult<"db.try"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const set = (p: Partial<Form>) => {
    setForm((f) => ({ ...f, ...p }));
    setTried(null);
    setError(null);
  };
  const result = useMemo(() => fieldsOf(form), [form]);
  const problem = asked && "problem" in result ? result : null;
  const bad = (at: string) => problem?.at === at && problem.problem;

  const run = async (what: "try" | "save", yes = false) => {
    setAsked(true);
    if ("problem" in result || busy) return;
    setBusy(what);
    setError(null);
    setTried(null);
    try {
      if (what === "try") setTried(await client.request("db.try", { id: connection?.id ?? null, fields: result.fields, ...(yes && { yes }) }));
      else return onSaved(await client.request("db.save", { id: connection?.id ?? null, fields: result.fields }));
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };
  const file = form.kind === "sqlite";
  const kube = !file && form.by === "kube";
  return (
    <Dialog title={connection ? `Change ${connection.fields.name}` : "New connection"} onClose={onClose} className="max-h-[92dvh] w-[min(42rem,94vw)]!">
      <form
        noValidate
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run("save");
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4">
          {!connection && (
            <>
              <FoundList
                client={client}
                picked={chosen}
                onFolder={(then) => setLookIn({ then })}
                onPick={(f) => {
                  setChosen(f.id);
                  set(formFound(f));
                  setAsked(false);
                  byHand.current?.scrollIntoView({ block: "start", container: "nearest" } as ScrollIntoViewOptions);
                }}
              />
              <div className="shrink-0 border-t border-line" />
              <h3 ref={byHand} className="scroll-mt-4 text-sm font-medium">
                {chosen === null ? "Or type it yourself" : "Check it, then save"}
              </h3>
            </>
          )}
          <Line label="Kind">
            <Select<DbKind> aria-label="Kind" className="max-w-64" value={form.kind} options={kindChoices} onPick={(kind) => set({ kind })} />
          </Line>
          <Line label="Name" bad={bad("name")}>
            <TextField aria-label="Name" autoFocus={!connection} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Shop" autoComplete="off" />
          </Line>
          <Line label="Stage" hint={form.stage === "prod" && form.may !== "read" ? "For prod you also type the name of the connection before a change runs." : undefined}>
            <Segments label="Stage" value={form.stage} all={STAGES} onPick={(stage) => (setForm((f) => ({ ...withStage(f, stage), stagePicked: true })), setTried(null))} />
          </Line>
          <Line label="What it may do" hint={form.stage === "prod" && form.may === "read" && form.kind !== "sqlite" ? "For prod, use a login of the database that may only read. That is the sure way; the app’s own check comes on top." : form.kind === "sqlserver" && form.may === "read" ? "SQL Server can’t be told to refuse changes. The app lets through only what surely reads, and takes back everything after. A login that may only read is safer." : form.stage === "prod" && form.may === "change" ? "On prod you still see each change and say yes before it runs." : MAY_HINT[form.may]}>
            <Select aria-label="What it may do" className="max-w-64" value={form.may} options={choices(MAYS)} onPick={(may) => set({ may, mayPicked: true })} />
          </Line>
          <div className="border-t border-line" />
          {file ? (
            <Line label="File" bad={bad("file")}>
              <div className="flex gap-2">
                <TextField aria-label="File" value={form.file} onChange={(e) => set({ file: e.target.value })} spellCheck={false} autoComplete="off" className="min-w-0 flex-1 font-mono text-xs!" />
                <Button onClick={() => setPicking(true)}>Pick a file</Button>
              </div>
            </Line>
          ) : (
            <Line label="How to reach it">
              <Segments label="How to reach it" value={form.by} all={BY} onPick={(by) => set({ by })} />
            </Line>
          )}
          {kube && <Kube client={client} saved={connection !== null} form={form} set={set} setForm={setForm} bad={bad} />}
          {!file && !kube && (
            <>
              <Line label="Host and port" bad={bad("host") || bad("port")}>
                <div className="flex gap-2">
                  <Typed name="host" form={form} set={set} placeholder="127.0.0.1" />
                  <Typed name="port" form={form} set={set} placeholder={PORTS[form.kind]} className="max-w-24" />
                </div>
              </Line>
              {(["user", "password", "database"] as const).map((name) => (
                <Line key={name} label={VALUES[name]} bad={bad(name)} hint={name !== "password" ? undefined : form.found !== null && form.values.password.value === "" ? "The app has the password where it was found. When you save, it is kept encrypted on this computer." : "Kept encrypted on this computer."}>
                  <Typed name={name} form={form} set={set} placeholder={name === "database" && form.kind === "postgres" ? "The one named like the user" : ""} />
                </Line>
              ))}
            </>
          )}
          {!file && (
            <Line label="Encrypted" hint={ENCRYPT_HINT[form.encrypt]}>
              <Select aria-label="Encrypted" className="max-w-64" value={form.encrypt} options={choices(ENCRYPTS)} onPick={(encrypt) => set({ encrypt })} />
            </Line>
          )}
          {kube && (
            <Line label="Other programs" hint={form.openPort ? "While it is connected, every program you start on this computer can knock there, and still needs the password. “What it may do” does not hold for them. Agents can’t get there." : "For DBeaver, psql and the like: a port on this computer that leads to this database while it is connected."}>
              <div className="flex min-h-8 items-center gap-2 text-sm">
                <Switch on={form.openPort} label="Let other programs on this computer in" onChange={(openPort) => set({ openPort })} />
                Let them in
              </div>
            </Line>
          )}
        </div>
        <footer className="flex flex-col gap-2 border-t border-line p-4">
          <ErrorText>{error}</ErrorText>
          {tried && !tried.ok && !tried.asks && tried.steps.length > 0 && <StepList steps={tried.steps} />}
          {tried && (
            <p role="status" className={`text-sm [overflow-wrap:anywhere] ${tried.asks ? "" : tried.ok ? "text-good" : "text-bad"}`}>
              {tried.message}
              {tried.ok && tried.version && !tried.message.includes(tried.version) && <span className="text-quiet"> {tried.version}</span>}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button className="mr-auto" disabled={busy !== null} onClick={() => void run("try", tried?.asks === true)} aria-describedby={id}>
              {busy === "try" ? "Trying it…" : tried?.asks ? "Start it and try" : "Try it"}
            </Button>
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" look="main" disabled={busy !== null}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
          </div>
        </footer>
      </form>
      {lookIn && <PickFolder client={client} onClose={() => setLookIn(null)} onPick={(path) => (setLookIn(null), lookIn.then(path))} />}
      {picking && <FilePicker client={client} title="Pick a database file" like="sqlite" onClose={() => setPicking(false)} onPick={(file) => (set({ file, ...(form.name === "" && { name: file.split("/").at(-1)!.replace(/\.[^.]+$/, "") }) }), setPicking(false))} />}
    </Dialog>
  );
}

function Typed({ name, form, set, placeholder = "", className = "" }: { name: ValueName; form: Form; set: (p: Partial<Form>) => void; placeholder?: string; className?: string }) {
  const v = form.values[name];
  return (
    <TextField
      aria-label={VALUES[name]}
      type={name === "password" ? "password" : "text"}
      inputMode={name === "port" ? "numeric" : undefined}
      value={v.value}
      placeholder={name === "password" && form.hasPassword ? "Unchanged" : name === "password" && form.found !== null && form.by === "direct" ? "Found, not shown" : placeholder}
      spellCheck={false}
      autoComplete={name === "password" ? "new-password" : "off"}
      onChange={(e) => set({ values: { ...form.values, [name]: { from: "typed", value: e.target.value, name: "" } } })}
      className={`w-full ${name === "password" ? "" : "font-mono text-sm!"} ${className}`}
    />
  );
}

type Look = { busy: boolean; error: string | null; again: () => void };
/**
 * A name from a list of the cluster. What is set stays there and can be changed while the list comes or when it does not:
 * then it is typed. `live` = each letter counts at once; otherwise what it stands for is looked up when it is done.
 */
function Named({ label, value, options, look, what, live = false, mono = false, onPick, children }: { label: string; value: string; options: readonly Choice[] | null; look: Look; /** "The app", for the text when its list does not come. */ what: string; live?: boolean; mono?: boolean; onPick: (value: string, typed: boolean) => void; /** Before the field that is typed in. */ children?: ReactNode }) {
  const [writing, setWriting] = useState(false);
  const typing = writing || options === null ? writing || look.error !== null : options.length === 0;
  const shown = [...(value === "" || !options?.some((o) => o.value === value) ? [{ value, label: value === "" ? (live ? "Not given" : "Pick one") : (value.split("/").at(-1) ?? value) }] : []), ...(options ?? []).filter((o) => o.value !== "" || value !== "")];
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {typing ? (
          <>
            {children}
            <TextField aria-label={label} key={live ? "live" : value} {...(live ? { value, onChange: (e: ChangeEvent<HTMLInputElement>) => onPick(e.target.value.trim(), true) } : { defaultValue: value.split("/").at(-1), onBlur: (e: FocusEvent<HTMLInputElement>) => e.target.value.trim() !== value.split("/").at(-1) && onPick(e.target.value.trim(), true), onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && (e.preventDefault(), e.currentTarget.blur()) })} spellCheck={false} autoComplete="off" placeholder={live ? "DB_USER" : ""} className="w-full max-w-sm min-w-0 flex-1 font-mono text-xs!" />
          </>
        ) : (
          <Select aria-label={label} className={`w-full max-w-sm min-w-0 flex-1 ${mono ? "font-mono text-xs!" : ""}`} value={value} options={shown} onPick={(v) => onPick(v, false)} />
        )}
        {look.busy && !typing && <span role="status" className="shrink-0 text-xs text-quiet">Loading…</span>}
        {(options?.length !== 0 || typing) && !(typing && !writing) && (
          <button type="button" onClick={() => setWriting(!writing)} className="shrink-0 text-sm text-quiet hover:text-ink">
            {writing ? "Pick it" : "Type it"}
          </button>
        )}
      </div>
      {look.error && !live && (
        <Problem error={`${what} can’t be listed. ${look.error} You can type the name.`} onAgain={look.again} />
      )}
    </>
  );
}

/** Cluster, namespace, what runs in it, and which of its variables say how to sign in. */
function Kube({ client, saved, form, set, setForm, bad }: { client: WsClient; /** It is changed, so what was kept is not filled up by guesses. */ saved: boolean; form: Form; set: (p: Partial<Form>) => void; setForm: (f: (old: Form) => Form) => void; bad: (at: string) => string | false }) {
  const { context, namespace, target, container } = form;
  const contexts = useLook(client, "kube.contexts", {});
  const namespaces = useLook(client, "kube.namespaces", context ? { context } : null);
  const targets = useLook(client, "kube.targets", context && namespace ? { context, namespace } : null);
  const variables = useLook(client, "kube.variables", context && namespace && target ? { context, namespace, target, container } : null);
  const known = variables.data?.variables ?? null;
  /** What was chosen before another app was picked. Null = the same as when the form was opened. */
  const before = useRef<Form["values"] | null>(null);
  // Good guesses are filled in once they are there; what the user wrote stays.
  useEffect(() => {
    if (!known || (saved && before.current === null)) return;
    const old = before.current;
    before.current = null;
    setForm((f) => guessed(old === null ? f : withoutMissing(f, old, known), known));
  }, [known]);
  const move = (p: Partial<Form>) => {
    before.current ??= form.values;
    set({ container: null, ...p });
  };
  const all = targets.data?.targets ?? [];
  const now = all.find((t) => t.kind === target?.kind && t.name === target.name);
  const names = (list: readonly string[] | undefined) => list?.map((n) => ({ value: n, label: n })) ?? null;
  const byKind = (Object.keys(OF) as KubeTarget["kind"][]).flatMap((kind) => all.filter((t) => t.kind === kind));
  const targetOptions = byKind.map((t) => ({ value: `${t.kind}/${t.name}`, label: t.name, note: [OF[t.kind], t.ports.length > 0 && `port ${t.ports.join(", ")}`, !t.ready && "not running"].filter(Boolean).join(", ") }));
  const [kind, setKind] = useState<KubeTarget["kind"]>("deployment");
  const kindNow = target?.kind ?? kind;
  const setTarget = (kind: KubeTarget["kind"], name: string) => move({ target: name === "" ? null : { kind, name }, how: "auto" });
  return (
    <>
      <Line label="Cluster" bad={bad("context")}>
        <Named label="Cluster" what="The clusters" value={context} look={contexts} options={contexts.data ? contexts.data.contexts.map((c) => ({ value: c.name, label: c.name, note: c.cluster === c.name ? null : c.cluster })) : null} onPick={(c) => (setForm((f) => withContext(f, c)), move({ namespace: contexts.data?.contexts.find((x) => x.name === c)?.namespace ?? "", target: null }))} />
        {contexts.data?.contexts.length === 0 && <p className="text-xs text-quiet">No clusters are set up for kubectl on this computer.</p>}
      </Line>
      {context && (
        <Line label="Namespace" bad={bad("namespace")}>
          <Named label="Namespace" what="The namespaces" value={namespace} look={namespaces} options={names(namespaces.data?.namespaces)} onPick={(n) => move({ namespace: n, target: null })} />
        </Line>
      )}
      {context && namespace && (
        <Line label="App or database" bad={bad("target")} hint={target?.kind === "pod" ? "A pod gets another name with each release. A deployment or service stays." : target ? undefined : "The database itself, or an app that uses it. How to get there is found out."}>
          <Named label="App or database" what="What runs there" value={target ? `${target.kind}/${target.name}` : ""} look={targets} options={targets.data ? targetOptions : null} onPick={(v, typed) => {
            if (typed) return setTarget(kindNow, v);
            const [kind, name] = v.split("/") as [KubeTarget["kind"], string];
            setTarget(kind, name);
          }}>
            <Select aria-label="What it is" value={kindNow} options={choices(OF)} onPick={(k) => (setKind(k), target && setTarget(k, target.name))} />
          </Named>
          {targets.data && all.length === 0 && <p className="text-xs text-quiet">Nothing runs in this namespace, or you may not see it.</p>}
        </Line>
      )}
      {now && now.containers.length > 1 && (
        <Line label="Container">
          <Select aria-label="Container" className="w-full max-w-sm" value={container ?? ""} options={[{ value: "", label: "Automatic" }, ...now.containers.map((c) => ({ value: c, label: c }))]} onPick={(c) => move({ container: c || null })} />
        </Line>
      )}
      {target && (
        <>
          {variables.busy && <p role="status" className="text-xs text-quiet">Loading the variables of the pod…</p>}
          <Problem error={variables.error && `The variables of the pod can’t be listed. ${variables.error} You can type their names, like DB_USER, and save.`} onAgain={variables.again} />
          {VALUE_NAMES.map((name) => {
            const v = form.values[name];
            const inPod = v.from === "pod";
            const from = (k: KubeVariable) => [k.source ?? "in the pod", k.like === "url" && "an address, holds all of them"].filter(Boolean).join(", ");
            const first = (k: KubeVariable) => Number(k.like === name || k.like === "url");
            const look = doubt(form.values, name, known);
            return (
              <Line key={name} label={VALUES[name]} bad={bad(name)} hint={name === "password" && !inPod ? "Kept encrypted on this computer." : name === "host" && (inPod ? v.name : v.value) === "" ? "Leave it empty when the database runs in this pod itself." : undefined}>
                <div className="flex min-w-0 flex-wrap gap-2">
                  <div className="segments">
                    <button type="button" aria-pressed={inPod} onClick={() => !inPod && set({ values: { ...form.values, [name]: { from: "pod", value: "", name: "" } } })}>
                      From the pod
                    </button>
                    <button type="button" aria-pressed={!inPod} onClick={() => inPod && set({ values: { ...form.values, [name]: { from: "typed", value: "", name: "" } } })}>
                      Typed
                    </button>
                  </div>
                  {inPod ? (
                    <div className="flex min-w-48 flex-1">
                      <Named live mono label={`Variable with the ${VALUES[name].toLowerCase()}`} what="The variables" value={v.name} look={{ ...variables, busy: false }} options={known && [{ value: "", label: "Not given" }, ...[...known].sort((a, b) => first(b) - first(a)).map((k) => ({ value: k.name, label: k.name, note: from(k) }))]} onPick={(n) => set({ values: { ...form.values, [name]: { from: "pod", value: "", name: n } } })} />
                    </div>
                  ) : (
                    <div className="flex min-w-48 flex-1">
                      <Typed name={name} form={form} set={set} placeholder={name === "port" ? PORTS[form.kind] : ""} />
                    </div>
                  )}
                </div>
                {look && <p role="status" className="text-xs text-ask">{look}</p>}
              </Line>
            );
          })}
          <p className="text-xs text-quiet">What is taken from the pod is read each time it connects. The password is never shown or kept.</p>
        </>
      )}
    </>
  );
}
