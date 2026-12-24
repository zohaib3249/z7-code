import { useEffect, useRef, useState } from "react";
import type { ClaudeWindow, LimitsView } from "../../../../shared/limits.ts";
import { PROVIDERS, type ProviderId } from "../../../../shared/providers.ts";
import { askedText, level, longText, markKey, percentText, resetText, shortName, shownWindows, type Level } from "../../logic/limits.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, IconButton, Link } from "../bits.tsx";
import { useAction, useAnswer, useNow } from "../hooks.ts";
import { Mark } from "../Mark.tsx";
import { Above } from "./Above.tsx";

const FILL: Record<Level, string> = { ok: "bg-main", near: "bg-ask", full: "bg-bad" };
const TEXT: Record<Level, string> = { ok: "text-ink", near: "text-ask", full: "text-bad" };
const lookOf = (w: ClaudeWindow) => level(w.percent ?? 0, 100, 80);
const TOPICS = ["limits", "settings", "providers"] as const;

/** Whose: of the account of a chat, or of this one. */
type Whose = { threadId?: string; account?: string };

/** The limits of one program. `view` = Claude's, which can also stop everything. */
export function useLimits(client: WsClient, provider: ProviderId, of: Whose) {
  const claude = useAnswer(client, "limits.get", provider === "claude" ? of : null, TOPICS);
  const other = useAnswer(client, "limits.program", provider === "claude" ? null : { provider, ...of }, TOPICS);
  const asks = useAction({ again: true });
  const view: LimitsView | null = provider === "claude" ? claude.data : null;
  const { refresh } = provider === "claude" ? claude : other;
  const data = view ? { account: view.account, windows: shownWindows(view), problem: view.problem, asking: view.asking } : provider === "claude" ? null : other.data;
  const again = () =>
    void asks.run(async () => {
      await (provider === "claude" ? client.request("limits.get", { ...of, again: true }) : client.request("limits.program", { provider, ...of, again: true }));
      refresh();
    });
  return { data, view, refresh, again, error: asks.error ?? (provider === "claude" ? claude.error : other.error), busy: asks.phase !== "ready" || data?.asking === true };
}

/** How much of the program's limits is used, always in sight by the message box. A press shows more. */
export function LimitLine({ client, provider, of, working }: { client: WsClient; provider: ProviderId; of: Whose; /** An answer runs, so the numbers move. */ working: boolean }) {
  const { data, refresh } = useLimits(client, provider, of);
  const now = useNow();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The server asks the program itself, at most every two minutes.
  useEffect(() => {
    refresh();
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), working ? 60_000 : 300_000);
    return () => clearInterval(timer);
  }, [refresh, working]);
  if (!data) return null;
  const two = data.windows.slice(0, 2);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`How much of ${PROVIDERS[provider]}’s limits is used`}
        onPointerDown={(e) => open && e.stopPropagation()}
        onClick={() => setOpen(!open)}
        className="flex min-h-6 max-w-full items-center gap-4 rounded-md px-2 text-xs text-quiet tabular-nums hover:bg-hover pointer-coarse:min-h-9"
      >
        {data.account !== null && <span className="max-w-40 truncate">{data.account}</span>}
        {two.length === 0 && <span>{data.asking ? "Limits…" : "Limits not known"}</span>}
        {two.map((w) => (
          <span key={w.id} className="flex items-center gap-1.5 whitespace-nowrap">
            <span>{shortName(w.name)}</span>
            <Meter w={w} className="w-10 @max-xs:hidden" />
            <span className={`font-medium ${TEXT[lookOf(w)]}`}>{w.percent === null ? "–" : percentText(w.percent)}</span>
            {w.resetsAt !== null && <span title={resetText(w, now, PROVIDERS[provider])} className="@max-xl:hidden">resets in {longText(Date.parse(w.resetsAt) - now)}</span>}
          </span>
        ))}
      </button>
      {open && (
        <Above label={`${PROVIDERS[provider]}’s limits`} at={button.current!} onClose={() => setOpen(false)}>
          <More client={client} provider={provider} of={of} now={now} />
        </Above>
      )}
    </>
  );
}

const Meter = ({ w, className }: { w: ClaudeWindow; className: string }) => (
  <span aria-hidden className={`h-1 overflow-hidden rounded-full bg-picked ${className}`}>
    <span className={`block h-full rounded-full transition-[width] duration-300 ${FILL[lookOf(w)]}`} style={{ width: `${Math.min(100, w.percent ?? 0)}%` }} />
  </span>
);

/** Every window of a program, when it was read, and a button to read it again. Also on the page Limits. */
export function More({ client, provider, of, now, page = false }: { client: WsClient; provider: ProviderId; of: Whose; now: number; page?: boolean }) {
  const { data, view, again, error, busy } = useLimits(client, provider, of);
  const saved = useAnswer(client, "settings.get", {}, ["settings"]).data;
  if (!data) return error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>;
  const name = PROVIDERS[provider];
  const asked = askedText(data.windows.find((w) => w.at !== "")?.at, data.asking, now, name);
  return (
    <>
      {data.account !== null && <p className="mb-3 truncate text-quiet">Account: {data.account}</p>}
      <ul className="flex flex-col gap-4">
        {data.windows.map((w) => (
          <li key={w.id} className="flex flex-col gap-1.5">
            <p className="flex justify-between gap-3">
              <span className="font-medium">{w.name}</span>
              <span className={`tabular-nums ${TEXT[lookOf(w)]}`}>{w.percent === null ? "Not known yet" : `${percentText(w.percent)} used`}</span>
            </p>
            <Meter w={w} className="block h-1.5! w-full" />
            {w.at !== "" && <p className="text-xs text-quiet">{resetText(w, now, name)}</p>}
            {saved && view && markKey(w.id) && <Mark small client={client} view={view} settings={saved.settings} setting={markKey(w.id)!} name={w.name} now={now} />}
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
      <div className={`flex items-center gap-2 text-xs text-quiet ${data.windows.length > 0 ? "mt-4 border-t border-line pt-3" : ""}`}>
        <span className="min-w-0 flex-1">{data.problem ?? asked}</span>
        <IconButton icon="refresh" label={`Ask ${name} again how much is used`} disabled={busy} onClick={again} className={busy ? "motion-safe:animate-spin" : ""} />
        {!page && (
          <Link href={HREF.limits} className="shrink-0 text-accent hover:underline">
            All limits
          </Link>
        )}
      </div>
    </>
  );
}
