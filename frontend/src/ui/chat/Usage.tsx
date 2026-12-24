import { useEffect, useState } from "react";
import { clock } from "../../../../shared/clock.ts";
import type { AgentUsed, Run, ThreadUsage, Used } from "../../../../shared/protocol.ts";
import { providerOf } from "../../../../shared/providers.ts";
import { chatViewHref, readChatView } from "../../logic/route.ts";
import { costText, fromMemory, modelName, short, tokensText, usedText } from "../../logic/tokens.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Dialog, ErrorText, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";

const dollars = (n: number) => `$${n < 0.995 && n > 0 ? n.toFixed(2) : n.toFixed(n % 1 === 0 ? 0 : 2)}`;

/** Tokens and money of the chat in one line; a click shows them for each session and helper. */
export function UsageLine({ client, data: { thread, runs } }: { client: WsClient; data: ThreadData }) {
  const money = useAnswer(client, "thread.money", { threadId: thread.id }, []);
  const usage = useAnswer(client, "thread.usage", { threadId: thread.id }, []);
  const [open, setOpen] = useState(false);
  const done = runs.map((r) => r.completedAt).filter(Boolean).at(-1);
  const { refresh: again } = money;
  const { refresh } = usage;
  useEffect(() => {
    again();
    refresh();
  }, [again, refresh, done]);
  if (!money.data) return null;
  const tokens = usage.data?.total.tokens ?? 0;
  // The other programs say no price.
  const priced = money.data.used > 0 || providerOf(thread.model) === "claude";
  if (!priced && tokens === 0) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="What this chat used, for each session and helper" className="underline-offset-2 hover:text-ink hover:underline">
        {[tokens > 0 && tokensText(tokens), priced && dollars(money.data.used)].filter(Boolean).join(", ")} used
      </button>
      {open && <UsageDialog client={client} threadId={thread.id} onClose={() => setOpen(false)} />}
    </>
  );
}

/** At the end of an answer: what this one used. */
export function AnswerUsed({ client, run }: { client: WsClient; run: Run }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="What this answer used, its helpers included. Press for the whole chat" className="self-start text-left text-xs text-quiet tabular-nums underline-offset-2 hover:text-ink hover:underline">
        {usedText(run)}
      </button>
      {open && <UsageDialog client={client} threadId={run.threadId} onClose={() => setOpen(false)} />}
    </>
  );
}

function UsageDialog({ client, threadId, onClose }: { client: WsClient; threadId: string; onClose: () => void }) {
  const { data, error } = useAnswer(client, "thread.usage", { threadId }, []);
  return (
    <Dialog title="What this chat used" onClose={onClose} className="w-[min(46rem,94vw)]!">
      <div className="flex flex-col gap-6 overflow-y-auto px-4 pt-3 pb-5">{data ? <Shown threadId={threadId} usage={data} /> : error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}</div>
    </Dialog>
  );
}

function Shown({ threadId, usage }: { threadId: string; usage: ThreadUsage }) {
  const { total, agents, sessions, models, parts, uncounted } = usage;
  return (
    <>
      <section aria-label="The whole chat" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p className="text-xl font-medium tabular-nums">{tokensText(total.tokens)}</p>
          {(total.dollars > 0 || total.tokens === 0) && <p className="text-quiet tabular-nums">about {costText(total.dollars)}</p>}
          {total.tokens > 0 && <p className="text-sm text-quiet">{fromMemory(total)}% was read again from what was known already, which costs a tenth</p>}
        </div>
        <Table caption="The whole chat, its helpers and other repos included" agents={agents} total={total} parts={parts.map((p) => ({ ...p, href: chatViewHref(threadId, { ...readChatView(""), tab: "agents", agent: p.threadId }) }))} />
        {models.length > 0 && <p className="text-sm text-quiet">{models.map((m) => `${modelName(m.model)}: ${short(m.input + m.output + m.cacheRead + m.cacheWritten)}, ${costText(m.dollars)}`).join(". ")}.</p>}
        {uncounted > 0 && <p className="text-sm text-quiet">{uncounted === 1 ? "One answer has" : `${uncounted} answers have`} no token numbers: from before they were counted, or stopped too early. The money is counted where it was said.</p>}
        <p className="text-sm text-quiet">An answer is added when it ends.</p>
      </section>
      {sessions.length > 0 && (
        <section aria-label="Sessions" className="flex flex-col gap-2">
          <h3 className="font-medium">{sessions.length === 1 ? "One session" : `${sessions.length} sessions`}</h3>
          <p className="text-sm text-quiet">A session is one talk that is remembered. A chat gets a new one when the old one can’t go on.</p>
          {sessions.map((s, i) => (
            <details key={s.id} open={sessions.length === 1 ? false : i === 0} className="border-t border-line">
              <summary className="flex min-h-10 cursor-pointer flex-wrap items-center gap-x-4 gap-y-0.5 py-1.5">
                <span className="flex-1">
                  Session {sessions.length - i}, {when(s.from)}
                </span>
                <span className="text-sm text-quiet tabular-nums">
                  {s.answers === 1 ? "1 answer" : `${s.answers} answers`}, {tokensText(s.used.tokens)}, {costText(s.used.dollars)}
                </span>
              </summary>
              <div className="pb-3">
                <Table caption={`Session ${sessions.length - i}`} agents={s.agents} total={s.used} />
              </div>
            </details>
          ))}
        </section>
      )}
    </>
  );
}

const when = (iso: string) => `${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${clock(iso)}`;

function Table({ caption, agents, total, parts = [] }: { caption: string; agents: readonly AgentUsed[]; total: Used; /** Its agents in other repos. */ parts?: readonly { threadId: string; title: string; href: string; used: Used }[] }) {
  const cell = "py-1.5 pl-3 text-right tabular-nums whitespace-nowrap";
  const row = (u: Used) => (
    <>
      <td className={`${cell} max-sm:hidden`}>{short(u.input + u.cacheWritten)}</td>
      <td className={`${cell} max-sm:hidden`}>{short(u.cacheRead)}</td>
      <td className={`${cell} max-sm:hidden`}>{short(u.output)}</td>
      <td className={cell}>{short(u.tokens)}</td>
      <td className={cell}>{costText(u.dollars)}</td>
    </>
  );
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-line text-quiet [&>th]:py-1.5 [&>th]:pl-3 [&>th]:text-right [&>th]:font-normal">
          <th className="pl-0! text-left!">Who</th>
          <th className="max-sm:hidden" title="What was sent for the first time">
            New
          </th>
          <th className="max-sm:hidden" title="What was known already and read again">
            Read again
          </th>
          <th className="max-sm:hidden" title="What was written and thought">
            Written
          </th>
          <th>Tokens</th>
          <th>Cost</th>
        </tr>
      </thead>
      <tbody>
        {agents.map((a) => (
          <tr key={a.name ?? ""} className="border-b border-line">
            <th scope="row" className="py-1.5 text-left font-normal [overflow-wrap:anywhere]">
              {a.title}
              {a.name !== null && a.times > 1 && <span className="text-quiet"> ({a.times} times)</span>}
            </th>
            {row(a.used)}
          </tr>
        ))}
        {parts.map((p) => (
          <tr key={p.threadId} className="border-b border-line">
            <th scope="row" className="py-1.5 text-left font-normal [overflow-wrap:anywhere]">
              <Link href={p.href} className="hover:underline">
                {p.title}
              </Link>
            </th>
            {row(p.used)}
          </tr>
        ))}
        <tr className="font-medium">
          <th scope="row" className="py-1.5 text-left font-medium">
            Together
          </th>
          {row(total)}
        </tr>
      </tbody>
    </table>
  );
}
