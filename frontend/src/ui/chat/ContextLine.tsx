import { useEffect, useRef, useState } from "react";
import type { ContextView } from "../../../../shared/context.ts";
import { PROVIDERS, type ProviderId } from "../../../../shared/providers.ts";
import { contextShare, SHORTEN_CHOICES, shortenText } from "../../logic/contextView.ts";
import { short } from "../../logic/tokens.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { useSave } from "../settings/bits.tsx";
import { Above } from "./Above.tsx";

const COLORS = ["bg-main", "bg-second", "bg-violet", "bg-teal", "bg-good", "bg-quiet"];

/** How much of the chat the model has in view, beside the limits. A press shows what it is made of. */
export function ContextLine({ client, threadId, provider, working, onShorten }: { client: WsClient; threadId: string; provider: ProviderId; working: boolean; onShorten: () => void }) {
  const { data, refresh } = useAnswer(client, "thread.context", { threadId }, ["settings"]);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Once more a moment after the end: only then the program has it all counted.
    const later = setTimeout(refresh, 1_500);
    const timer = working ? setInterval(() => document.visibilityState === "visible" && refresh(), 15_000) : undefined;
    return () => {
      clearTimeout(later);
      clearInterval(timer);
    };
  }, [refresh, working]);
  const c = data?.context;
  if (!data) return null;
  if (!c)
    return (
      <span title={`${PROVIDERS[provider]} has nothing of this chat in view yet. It gets what it needs with your next message.`} className="px-2 text-xs text-quiet">
        Context –
      </span>
    );
  const share = contextShare(c);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`How much of this chat ${PROVIDERS[provider]} has in view`}
        onPointerDown={(e) => open && e.stopPropagation()}
        onClick={() => setOpen(!open)}
        className="flex min-h-6 items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap text-quiet tabular-nums hover:bg-hover pointer-coarse:min-h-9"
      >
        <span>Context</span>
        <span className={`font-medium ${share !== null && share >= 80 ? "text-ask" : "text-ink"}`}>
          {c.said ? "" : "~"}
          {short(c.used)}
        </span>
        {c.size !== null && <span>of {short(c.size)}</span>}
      </button>
      {open && (
        <Above label="What is in the context" at={button.current!} onClose={() => setOpen(false)}>
          <Parts client={client} context={c} name={PROVIDERS[provider]} working={working} onShorten={() => (setOpen(false), onShorten())} />
        </Above>
      )}
    </>
  );
}

function Parts({ client, context: c, name, working, onShorten }: { client: WsClient; context: ContextView; name: string; working: boolean; onShorten: () => void }) {
  const saved = useAnswer(client, "settings.get", {}, ["settings"]).data;
  const saver = useSave(client);
  const share = contextShare(c);
  const whole = c.size ?? c.used;
  return (
    <div className="flex flex-col gap-3">
      <p className="flex justify-between gap-3 tabular-nums">
        <span className="font-medium">Context</span>
        <span>
          {c.said ? "" : "about "}
          {short(c.used)}
          {c.size !== null && ` of ${short(c.size)} tokens, ${share}%`}
          {c.size === null && " tokens"}
        </span>
      </p>
      <div aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-picked">
        {c.parts.map((p, i) => (
          <span key={p.name} className={COLORS[Math.min(i, COLORS.length - 1)]} style={{ width: `${(p.tokens / whole) * 100}%` }} />
        ))}
      </div>
      <ul className="flex flex-col gap-1.5">
        {c.parts.map((p, i) => (
          <li key={p.name} className="flex items-baseline gap-2">
            <span aria-hidden className={`size-2 shrink-0 rounded-xs ${COLORS[Math.min(i, COLORS.length - 1)]}`} />
            <span className="min-w-0 flex-1">{p.name}</span>
            <span className="text-quiet tabular-nums">{short(p.tokens)}</span>
          </li>
        ))}
      </ul>
      {!c.said && <p className="text-xs text-quiet">Counted by the app, because {name} has not said how much it has in view here. {name}’s own instructions and tools come on top.</p>}
      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="flex items-center justify-between gap-3">
          <span>Shorten by itself at</span>
          {saved && <Select aria-label="Shorten by itself at" value={String(saved.settings.shortenAt ?? "")} options={SHORTEN_CHOICES} onPick={(v) => void saver.save({ shortenAt: v === "" ? null : Number(v) })} />}
        </div>
        <p className="text-xs text-quiet">{shortenText(c, name)}</p>
        {saver.says}
        <Button disabled={working} onClick={onShorten} className="self-start">
          Make shorter now
        </Button>
        {working && <p className="text-xs text-quiet">Possible once this answer is done.</p>}
      </div>
    </div>
  );
}
