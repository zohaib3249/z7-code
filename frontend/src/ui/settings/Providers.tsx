// Layout and flow adapted from T3 Code (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt): ProviderInstanceCard, ProviderModelsSection, ProviderAuthTerminal.
import { useId, useRef, useState } from "react";
import { bareModel, type ModelOption, PROVIDERS, type ProviderView, setUpKey, type SetUpStep, type SetUpWhat } from "../../../../shared/providers.ts";
import { offered } from "../../logic/models.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton, Switch, TextField } from "../bits.tsx";
import { AccountsOf, hasAccounts, SetUpTerminal } from "../ProviderAccounts.tsx";
import { sizeFor } from "../code/termSize.ts";
import { useAction, useAnswer } from "../hooks.ts";
import { useScrolled } from "../long.tsx";
import { Icon } from "../icons.tsx";
import { ProviderIcon } from "../ProviderIcon.tsx";
import { ApiModelsSection } from "./ApiModels.tsx";
import { Section } from "./bits.tsx";

const FILTER_FROM = 8;

/** The first that fits, in this order. */
function status(p: ProviderView): { text: string; dot: string } {
  if (p.state === "looking") return { text: "Checking…", dot: "animate-pulse bg-quiet" };
  if (p.state === "missing") return { text: "Not installed", dot: "bg-quiet/50" };
  if (p.state === "signed-out") return { text: "Not signed in", dot: "bg-ask" };
  if (p.state === "broken") return { text: "Doesn't work", dot: "bg-bad" };
  if (!p.on) return { text: "Ready, but off", dot: "bg-quiet/50" };
  return { text: p.id === "claude" && p.says ? "Signed in" : "Ready", dot: "bg-good" };
}

/** Every program chats can work with: install it, sign in, and pick which of its models are offered. */
export function ProvidersSection({ client }: { client: WsClient }) {
  const all = useAnswer(client, "providers.list", {}, ["providers"]);
  const look = useAction({ again: true });
  const api = all.data?.providers.find((p) => p.id === "api");
  return (
    <>
      <Section title="Programs" about="Each one works with its own sign-in. The models of those that are on can be picked in every chat.">
        {all.data?.providers.map((p) => p.id !== "api" && <ProviderCard key={p.id} client={client} provider={p} />)}
        {!all.data && !all.error && <p className="py-3 text-quiet">Checking…</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-2.5">
          <p className="text-sm text-quiet">Installed a program or signed in outside of this page? Check again to see what is installed and who is signed in now.</p>
          <Button disabled={look.phase !== "ready"} onClick={() => void look.run(async () => void (await client.request("providers.list", { again: true }), all.refresh()))}>
            {look.phase === "busy" ? "Checking…" : "Check again"}
          </Button>
          <ErrorText>{look.error ?? all.error}</ErrorText>
        </div>
      </Section>
      <ApiModelsSection client={client} provider={api} install={api && <SetUp client={client} provider={api} />} />
    </>
  );
}

function ProviderCard({ client, provider: p }: { client: WsClient; provider: ProviderView }) {
  const turn = useAction({ again: true });
  const [open, setOpen] = useState(false);
  const id = useId();
  const name = PROVIDERS[p.id];
  const ready = p.state === "ready";
  const { text, dot } = status(p);
  return (
    <div className="border-t border-line">
      <div className="flex items-center gap-3 py-3">
        <button type="button" aria-expanded={open} aria-controls={id} aria-label={`${name}: ${text}`} onClick={() => setOpen(!open)} className="group flex min-w-0 flex-1 items-center gap-3 text-left">
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-md bg-raised ${ready && p.on ? "" : "opacity-60"}`}>
            <ProviderIcon provider={p.id} size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="group-hover:underline group-hover:underline-offset-2">{name}</span>
              {p.version && <code className="max-w-full truncate font-mono text-xs text-quiet">{/^\d/.test(p.version) ? `v${p.version}` : p.version}</code>}
            </span>
            <span className="flex items-baseline gap-2 text-sm text-quiet">
              <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {text}
                {p.says && ` · ${p.says}`}
              </span>
            </span>
          </span>
          <Icon name="down" size={14} className={`shrink-0 text-quiet transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {/* Automations and helpers need Claude. */}
        {p.id !== "claude" && <Switch on={p.on} label={`Use ${name} in chats`} disabled={turn.phase !== "ready"} onChange={(on) => void turn.run(() => client.request("providers.turn", { id: p.id, on }))} />}
      </div>
      <ErrorText>{turn.error}</ErrorText>
      {(open || (p.on && ["missing", "signed-out", "broken"].includes(p.state))) && (
        <div id={id} className="flex flex-col gap-4 pb-4 sm:pl-11">
          <SetUp client={client} provider={p} />
          {ready || p.state === "signed-out" ? <AccountsOf client={client} provider={p.id} /> : null}
          {ready && <Models client={client} provider={p} />}
        </div>
      )}
    </div>
  );
}

const SAYS: Record<SetUpWhat, { button: string; about: string }> = {
  install: { button: "Install", about: "This installs it on your computer, with the command of its maker:" },
  "sign-in": { button: "Sign in", about: "This signs you in, in a small terminal below:" },
};

/** Installs it or signs in, in a terminal of the user. */
function SetUp({ client, provider: p }: { client: WsClient; provider: ProviderView }) {
  const key = setUpKey(p.id);
  const run = useAction({ again: true });
  const box = useRef<HTMLDivElement>(null);
  const list = useAnswer(client, "terminal.list", { threadId: key }, ["terminals"]);
  const terminal = list.data?.terminals[0];
  // Signing in again stands with each account, for those that can have more than one.
  const steps = (Object.entries(p.setUp) as [SetUpWhat, SetUpStep][]).filter(([what]) => !(what === "sign-in" && hasAccounts(p.id) && p.state !== "broken"));
  return (
    <div ref={box} className="flex flex-col gap-3 text-sm empty:hidden">
      {steps.map(([what, step]) => (
        <div key={what} className="flex flex-col gap-1.5">
          {step.says && <p>{step.says}</p>}
          {step.command !== "" && (
            <p className="text-quiet">{!step.runs ? `Run this in ${step.shell === "powershell" ? "PowerShell" : "a terminal of your own"}, then press Check again:` : p.state === "ready" ? "To use another account, sign in again:" : (step.tries?.length ?? 0) > 1 ? "This installs it on your computer. It tries these ways one after the other, until one works:" : SAYS[what].about}</p>
          )}
          {(step.tries?.length ?? 0) > 1 && (
            <ol className="flex list-decimal flex-col gap-1 pl-5">
              {step.tries!.map((t) => (
                <li key={t}>
                  <code className="font-mono text-xs [overflow-wrap:anywhere]">{t}</code>
                </li>
              ))}
            </ol>
          )}
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {step.command !== "" && (step.tries?.length ?? 0) <= 1 && <code className="min-w-0 flex-[1_1_240px] rounded-md bg-raised px-3 py-2 font-mono text-xs select-all [overflow-wrap:anywhere]">{step.command}</code>}
            {step.command !== "" && <CopyButton text={step.command} />}
            {step.runs && (
              <Button look={p.state === "ready" ? "plain" : "main"} disabled={run.phase !== "ready" || terminal?.over === false} onClick={() => void run.run(async () => void (await client.request("providers.setUp", { id: p.id, what, ...sizeFor(box.current) }), list.refresh()))}>
                {SAYS[what].button}
              </Button>
            )}
          </div>
          {p.id === "antigravity" && what === "sign-in" && <p className="text-quiet">It shows a link: open it, sign in with your Google account, then paste the code from that page into the terminal.</p>}
          {p.id === "gemini" && what === "sign-in" && <p className="text-quiet">Gemini asks how you want to sign in. Pick one, finish it in your browser, then press Done.</p>}
        </div>
      ))}
      <SetUpTerminal client={client} of={key} />
      <ErrorText>{run.error}</ErrorText>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => (setCopied(true), setTimeout(() => setCopied(false), 1500)),
          () => {}, // the command can be selected with one click
        )
      }
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

function Models({ client, provider: p }: { client: WsClient; provider: ProviderView }) {
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const change = useAction({ again: true });
  const busy = change.phase !== "ready";
  const found = offered(p.models.map(({ hidden: _, ...m }) => m), query).map((m) => p.models.find((o) => o.id === m.id)!);
  const hidden = found.filter((m) => m.hidden);
  const shown = found.filter((m) => !m.hidden);
  const list = useScrolled(found.length, query);
  const allHidden = p.models.filter((m) => m.hidden).length;
  const show = (models: readonly ModelOption[], on: boolean) => void change.run(() => client.request("providers.show", { models: models.map((m) => m.id), on }));
  const row = (m: ModelOption) => (
    <li key={m.id} className={`flex min-h-9 items-center gap-2 px-3 py-1 ${m.hidden ? "opacity-60" : ""}`}>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="[overflow-wrap:anywhere]">{m.label}</span>
        {bareModel(m.id) !== m.label && <code className="min-w-0 truncate font-mono text-xs text-quiet">{bareModel(m.id)}</code>}
        {m.own && <span className="text-xs text-quiet">added by you</span>}
      </span>
      {m.own && <IconButton icon="close" label={`Remove ${m.label}`} disabled={busy} className="size-7!" onClick={() => void change.run(() => client.request("providers.ownModel", { id: p.id, model: bareModel(m.id), on: false }))} />}
      <Switch on={!m.hidden} label={`Offer ${m.label} in chats`} disabled={busy} onChange={(on) => show([m], on)} />
    </li>
  );
  return (
    <section aria-label={`Models of ${PROVIDERS[p.id]}`} className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          Models{" "}
          <span className="text-quiet tabular-nums">
            {p.models.length}
            {allHidden > 0 && `, ${allHidden} hidden`}
          </span>
        </p>
        <span className="flex gap-1">
          <Button look="quiet" disabled={busy || hidden.length === 0} onClick={() => show(found, true)}>
            Show all
          </Button>
          <Button look="quiet" disabled={busy || shown.length === 0} onClick={() => show(found, false)}>
            Hide all
          </Button>
        </span>
      </div>
      {p.models.length >= FILTER_FROM && <TextField type="search" aria-label="Filter models" placeholder="Filter models" value={query} onChange={(e) => setQuery(e.target.value)} />}
      <ul onScroll={list.onScroll} className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line">
        {shown.slice(0, list.most).map(row)}
        {hidden.length > 0 && shown.length < list.most && <li className="bg-raised px-3 py-1 text-xs text-quiet">Not offered in chats</li>}
        {hidden.slice(0, Math.max(0, list.most - shown.length)).map(row)}
        {found.length === 0 && <li className="px-3 py-2 text-quiet">{query ? "No model with that name." : "It named no models. Add one below."}</li>}
      </ul>
      {typed === null ? (
        <Button look="quiet" className="self-start" onClick={() => setTyped("")}>
          Add a model by its name
        </Button>
      ) : (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void change.run(async () => {
              await client.request("providers.ownModel", { id: p.id, model: typed, on: true });
              setTyped(null);
            });
          }}
        >
          <TextField autoFocus aria-label="Name of the model" placeholder="As its maker writes it" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setTyped(null)} className="min-w-0 flex-[1_1_200px] font-mono" />
          <Button type="submit" look="main" disabled={busy || typed.trim() === ""}>
            Add
          </Button>
          <Button look="quiet" onClick={() => setTyped(null)}>
            Cancel
          </Button>
        </form>
      )}
      <ErrorText>{change.error}</ErrorText>
    </section>
  );
}
