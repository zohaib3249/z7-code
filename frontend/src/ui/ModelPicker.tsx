import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { effortText, PROVIDERS, providerOf, type ModelOption, type ProviderId, type ProviderView } from "../../../shared/providers.ts";
import type { ChatMode } from "../../../shared/protocol.ts";
import { bestEffort, heldFor, modelName, modelWords, offered } from "../logic/models.ts";
import { short } from "../logic/tokens.ts";
import { settingsHref } from "../logic/settingsPages.ts";
import { Link } from "./bits.tsx";
import type { WsClient } from "../rpc/socket.ts";
import { AccountPick } from "./ProviderAccounts.tsx";
import { useAnswer } from "./hooks.ts";
import { Icon } from "./icons.tsx";
import { useScrolled } from "./long.tsx";
import { ProviderIcon } from "./ProviderIcon.tsx";

const SEARCH_FROM = 8;
const NONE: readonly ProviderView[] = [];

/** The programs a chat can work with. Empty until they are known. */
export const useProviders = (client: WsClient): readonly ProviderView[] => useAnswer(client, "providers.list", {}, ["providers"]).data?.providers ?? NONE;

/** Whose model does it, and which. */
export const ModelMark = ({ providers, model, className = "" }: { providers: readonly ProviderView[]; model: string | null; className?: string }) =>
  model !== null && (
    <span className={`flex min-w-0 items-center gap-1.5 text-xs text-quiet ${className}`}>
      <ProviderIcon provider={providerOf(model)} size={12} />
      <span className="truncate">{modelWords(providers, model)}</span>
    </span>
  );

/** Which model answers, and how hard it thinks. The programs stand at the left once there is more than one. */
export function ModelPicker({ client, account, onAccount, providers, model, effort, onPick, mode = null, side = "down", disabled = false }: { client: WsClient; /** Null = the usual one of the program. */ account: string | null; /** Left out = it can't be changed here. */ onAccount?: ((account: string | null) => void) | undefined; providers: readonly ProviderView[]; model: string; effort: string | null; onPick: (model: string, effort: string | null, /** The way of working has to change with it. */ mode?: ChatMode) => void; /** The chat's way of working: a program that can't work in it is held back. */ mode?: ChatMode | null; side?: "up" | "down"; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<ProviderId>(providerOf(model));
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const usable = providers.filter((p) => p.on && p.state === "ready");
  const shown = usable.find((p) => p.id === at) ?? usable[0];
  const models = offered(shown?.models ?? [], query, model);
  // One service can have hundreds.
  const list = useScrolled(models.length, `${shown?.id}\n${query}`, models.findIndex((m) => m.id === model) + 10);
  const now = providers.flatMap((p) => p.models).find((m) => m.id === model);
  const many = offered(shown?.models ?? [], "", model).length >= SEARCH_FROM;
  // On a phone the button stands far from the edge the list is held at.
  useLayoutEffect(() => {
    const el = panel.current;
    if (el) el.style.right = `${Math.min(0, el.getBoundingClientRect().left - 8)}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLElement>("input[type=search]") ?? panel.current?.querySelector<HTMLElement>("[aria-selected=true]") ?? panel.current?.querySelector<HTMLElement>("[role=option]"))?.focus();
    panel.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  /** Why these are not for this chat as it is. */
  const held = shown ? heldFor(shown, mode) : null;
  const pick = (m: ModelOption) => {
    if (held && !held.instead) return;
    onPick(m.id, bestEffort(m, effort), held?.instead);
    close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    const all = [...panel.current!.querySelectorAll<HTMLElement>("[role=option]")];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") all[(i + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all.at(i <= 0 ? -1 : i - 1)?.focus();
    else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") models[0] && pick(models[0]);
    else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const name = modelName(now, model);
  return (
    <div ref={box} className="relative min-w-0" onKeyDown={onKeyDown} onBlur={(e) => e.relatedTarget && !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model: ${name}${effort ? `, thinking: ${effortText(effort)}` : ""}`}
        onClick={() => {
          setAt(providerOf(model));
          setQuery("");
          setOpen(!open);
        }}
        className="flex min-h-8 max-w-[min(13rem,100%)] items-center gap-1.5 rounded-md px-2 text-sm hover:bg-hover disabled:opacity-50 aria-expanded:bg-hover pointer-coarse:min-h-10"
      >
        <ProviderIcon provider={providerOf(model)} size={15} />
        <span className="truncate">{name}</span>
        {effort && now?.efforts.includes(effort) && <span className="text-quiet max-sm:hidden">{effortText(effort)}</span>}
        <Icon name="down" size={13} className="shrink-0 text-quiet" />
      </button>
      {open && (
        <div ref={panel} role="dialog" aria-label="Model" className={`absolute right-0 z-20 flex max-h-[min(460px,60vh)] w-[330px] max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-edge bg-float text-sm shadow-float ${side === "up" ? "bottom-10" : "top-10"}`}>
          {usable.length > 1 && (
            <div role="group" aria-label="Program" className="flex w-11 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line bg-raised p-1">
              {usable.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={PROVIDERS[p.id]}
                  aria-label={PROVIDERS[p.id]}
                  aria-pressed={p === shown}
                  onClick={() => {
                    setAt(p.id);
                    setQuery("");
                  }}
                  className={`flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-hover ${p === shown ? "bg-picked" : ""}`}
                >
                  <ProviderIcon provider={p.id} size={18} />
                </button>
              ))}
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {many && (
              <div className="relative border-b border-line">
                <Icon name="search" size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-quiet" />
                <input type="search" aria-label="Search models" placeholder={`Search ${shown ? PROVIDERS[shown.id] : ""} models`} value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 w-full bg-transparent pr-3 pl-8.5 outline-none placeholder:text-quiet" />
              </div>
            )}
            <div role="listbox" aria-label="Models" id={id} onScroll={list.onScroll} className="min-h-0 flex-1 overflow-y-auto p-1">
              {held && <p className="px-2 pt-1 pb-2 text-xs text-quiet">{held.why}</p>}
              {models.slice(0, list.most).map((m) => (
                <button key={m.id} type="button" role="option" aria-selected={m.id === model} disabled={held !== null && !held.instead} onClick={() => pick(m)} className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left enabled:hover:bg-hover disabled:opacity-50 pointer-coarse:min-h-10 ${m.id === model ? "bg-picked" : ""}`}>
                  <span className="min-w-0 flex-1 truncate">{m.label}</span>
                  {m.context !== undefined && <span title={`It can have ${short(m.context)} tokens in view`} className="shrink-0 text-xs text-quiet tabular-nums">{short(m.context)}</span>}
                  {m.id === model && <Icon name="check" size={14} className="shrink-0" />}
                </button>
              ))}
              {models.length === 0 && <p className="px-2 py-1.5 text-quiet">{query ? "No model with that name." : shown ? "All its models are hidden. Show some in Settings." : "No program is ready. Look in Settings."}</p>}
            </div>
            {now && now.efforts.length > 0 && now.provider === shown?.id && (
              <div className="border-t border-line p-2">
                <p className="pb-1.5 text-xs text-quiet">How hard {now.label} thinks</p>
                <div role="group" aria-label="How hard it thinks" className="flex flex-wrap">
                  {[null, ...now.efforts].map((e) => (
                    <button key={e ?? ""} type="button" aria-pressed={effort === e} onClick={() => onPick(model, e)} className={`min-h-6 rounded-md px-1.5 text-xs hover:bg-hover pointer-coarse:min-h-9 ${effort === e ? "bg-picked" : "text-quiet"}`}>
                      {e === null ? "Usual" : effortText(e)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {onAccount && shown?.id === providerOf(model) && <AccountPick client={client} provider={shown.id} account={account} onPick={(a) => (onAccount(a), close())} />}
            <div className="border-t border-line p-1">
              <Link href={settingsHref("providers")} className="flex min-h-7 items-center rounded-md px-2 text-quiet hover:bg-hover hover:text-ink">
                Add accounts or change programs
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
