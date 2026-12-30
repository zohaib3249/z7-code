import { STATE } from "../../../../shared/states.ts";
import { use, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { HelperLine, HelperPayload, HelperView, Item, MethodResult, PartLine } from "../../../../shared/protocol.ts";
import { useWho } from "../../logic/who.ts";
import { usedWords } from "../../logic/used.ts";
import { boxText, HELPER_STATE, helperRows, inTree, isWorking, mainAgent, taskText, usedText } from "../../logic/helpers.ts";
import { messageState, questionState } from "../../logic/letters.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { OpenPath } from "../../logic/paths.ts";
import { partAgent, readAgent } from "../../logic/parts.ts";
import type { ChatView } from "../../logic/route.ts";
import { chatMark } from "../../logic/sidebar.ts";
import { isActive } from "../../logic/timeline.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { OfChat } from "../artifacts/Card.tsx";
import { Button, ErrorText } from "../bits.tsx";
import { Past, useAction, useAnswer, useMarkText, useNow, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { ModelMark, useProviders } from "../ModelPicker.tsx";
import { AgentGraph, PART, TONE } from "./AgentGraph.tsx";
import { OfPart, PartView, showIn } from "./Parts.tsx";
import { Reply, Rows } from "./Rows.tsx";
import { Face } from "./Talk.tsx";
import { Scroller } from "./Scroller.tsx";

export const HelperState = ({ helper: { state, waits } }: { helper: Pick<HelperLine, "state" | "waits"> }) => {
  const textOf = useMarkText();
  return <span className={`shrink-0 text-sm ${TONE[state]}`}>{textOf({ text: waits ? STATE.waiting : HELPER_STATE[state], tone: state === "needs" ? "ask" : "quiet" })}</span>;
};

interface Shared {
  client: WsClient;
  data: ThreadData;
  connected: boolean;
  show: (patch: Partial<ChatView>) => void;
  toChat: () => void;
}

/** Which of the two was picked last, on this computer. */
const LOOK = "z7:agents";
const readLook = () => {
  try {
    return localStorage.getItem(LOOK) === "list" ? "list" : "graph";
  } catch {
    return "graph";
  }
};

/** Beside every chat: its own agent, and all that one started, also in other repos. */
export function AgentsPanel({ agent, list, error, repo, draftOf, ...p }: Shared & { /** Its own repo; null = it has none. */ repo: string | null; draftOf: (about: string) => ChatDraft; /** The one that is open. */ agent: string | null; list: MethodResult<"helpers.list"> | null; error: string | null }) {
  const { thread, runs } = p.data;
  const who = useWho();
  const textOf = useMarkText();
  const providers = useProviders(p.client);
  const clockNow = useNow(1000);
  const now = use(Past) ? null : clockNow;
  /** The keyboard goes on in what was opened; a reload leaves it alone. */
  const picked = useRef(false);
  const [look, setLook] = useState<"graph" | "list">(readLook);
  const parts = list?.parts ?? [];
  if (agent !== null) {
    const { part, agent: id } = readAgent(agent, parts);
    if (!part) return <OneAgent key={agent} {...p} id={agent} focus={picked.current} />;
    return (
      <OfPart key={agent} client={p.client} threadId={part.threadId}>
        {(data, older, live) => (id === null ? <PartView client={p.client} data={data} older={older} part={part} connected={p.connected && live} draft={draftOf(`chat:${part.threadId}`)} focus={picked.current} show={p.show} /> : <OneAgent {...p} connected={p.connected && live} data={data} id={id} focus={picked.current} show={showIn(part.threadId, p.show)} back={part.repo} />)}
      </OfPart>
    );
  }
  const running = runs.find(isActive);
  const mark = chatMark(thread) ?? (running ? { text: "Working", tone: "busy" as const } : null);
  const pick = (next: "graph" | "list") => {
    setLook(next);
    try {
      localStorage.setItem(LOOK, next);
    } catch {
      // It is only not remembered.
    }
  };
  const open = (id: string) => ((picked.current = true), p.show({ agent: id }));
  const tools = (more: ReactNode) => (
    <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-5 py-1.5">
      <div role="group" aria-label="How to show the agents" className="segments">
        {([["graph", "Graph"], ["list", "List"]] as const).map(([id, words]) => (
          <button key={id} type="button" aria-pressed={look === id} onClick={() => pick(id)}>
            {words}
          </button>
        ))}
      </div>
      {more}
    </div>
  );
  if (look === "graph" && list) return <AgentGraph key={thread.id} thread={thread} repo={repo} list={list} providers={providers} onOpen={open} toChat={p.toChat} tools={tools} />;
  if (look === "graph")
    return (
      <>
        {tools(null)}
        <div className="p-5">{error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}</div>
      </>
    );
  const row = "flex w-full flex-col gap-0.5 px-4 py-2.5 text-left hover:bg-hover";
  return (
    <>
    {tools(null)}
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div className="mx-auto flex w-full max-w-[640px] flex-col gap-6">
        <button type="button" aria-current="true" onClick={p.toChat} className={`${row} rounded-lg border border-line bg-card`}>
          <span className="flex w-full items-baseline justify-between gap-2">
            <span className="truncate font-medium">{mainAgent(thread)}</span>
            {mark && <span className={`shrink-0 text-sm ${TONE[PART[mark.tone]]}`}>{textOf(mark)}</span>}
          </span>
          {parts.length > 0 && <span className="text-sm">{[repo, ...new Set(parts.map((x) => x.repo))].filter(Boolean).join(" + ")}</span>}
          <ModelMark providers={providers} model={thread.model} />
          <span className="text-sm text-quiet">The main agent. You talk to it in the chat.</span>
        </button>
        <section className={parts.length > 0 && list?.helpers.length === 0 ? "hidden" : "flex flex-col"}>
          <h2 className="mb-2 px-1 font-medium">Started by it</h2>
          {error && !list ? <ErrorText>{error}</ErrorText> : !list ? <p className="px-1 text-quiet">Loading…</p> : list.helpers.length === 0 && <p className="px-1 text-sm text-quiet">None yet. When the main agent starts another agent, it shows up here. You can open it, see what it does and write to it.</p>}
          <ul className="rows empty:hidden">
            {inTree(list?.helpers ?? []).map(({ helper: h, by, depth }) => (
              <li key={h.id} className="px-0!">
                <button type="button" onClick={() => open(h.id)} className={`${row} mx-0!`} style={{ paddingLeft: 16 + 20 * Math.min(depth, 5) }}>
                  <span className="flex w-full items-baseline gap-2">
                    {isWorking(h) && <span aria-hidden className={`size-2 shrink-0 self-center rounded-full ${h.state === "needs" ? "bg-ask" : "animate-pulse bg-good motion-reduce:animate-none"}`} />}
                    {h.title.includes(": ") && <span className="self-center"><Face name={h.title} small /></span>}
                    <span className="min-w-0 flex-1 truncate font-medium">{h.title}</span>
                    <HelperState helper={h} />
                  </span>
                  <span className="w-full truncate text-sm text-quiet">{taskText(h)}</span>
                  {h.asked.map((a) => (
                    <Said key={a.question} words={`Asked the main agent: ${a.question}`} state={questionState(a.answer !== null, a.waits, isWorking(h))} />
                  ))}
                  {h.told.map((m, i) => (
                    <Said key={i} words={`The main agent wrote: ${m.text}`} state={messageState(m.read, isWorking(h))} />
                  ))}
                  {by && <span className="text-xs text-quiet">Started by {by.title}</span>}
                  <span className="flex w-full flex-wrap gap-x-3">
                    <ModelMark providers={providers} model={h.model} />
                    {usedText(h, now) && <span className="text-xs text-quiet tabular-nums">{usedText(h, now)}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        {parts.length > 0 && (
          <section className="flex flex-col">
            <h2 className="mb-2 px-1 font-medium">In other repos</h2>
            <ul className="rows">
              {parts.map((part) => (
                <li key={part.threadId} className="px-0!">
                  <button type="button" onClick={() => open(part.threadId)} className={`${row} mx-0!`}>
                    <span className="flex w-full items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">{part.repo}</span>
                      <PartMark part={part} />
                    </span>
                    <span className="w-full truncate text-sm text-quiet">{part.title}</span>
                    {part.branch !== null && <span className="w-full truncate font-mono text-xs text-quiet">{part.branch}</span>}
                  </button>
                  {inTree(part.helpers).map(({ helper: h, depth }) => (
                    <button key={h.id} type="button" onClick={() => open(partAgent(part.threadId, h.id))} className={`${row} border-t border-line`} style={{ paddingLeft: 36 + 20 * Math.min(depth, 5) }}>
                      <span className="flex w-full items-baseline gap-2">
                        {h.title.includes(": ") && <span className="self-center"><Face name={h.title} small /></span>}
                    <span className="min-w-0 flex-1 truncate font-medium">{h.title}</span>
                        <HelperState helper={h} />
                      </span>
                      <span className="w-full truncate text-sm text-quiet">{taskText(h)}</span>
                      <ModelMark providers={providers} model={h.model} />
                    </button>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
    </>
  );
}

/** The state is never cut off. */
const Said = ({ words, state }: { words: string; state: string }) => (
  <span className="flex w-full flex-wrap items-baseline gap-x-2 text-sm">
    <span className="max-w-full min-w-0 truncate">{words}</span>
    <span className="text-xs text-quiet">{state}</span>
  </span>
);

function PartMark({ part }: { part: PartLine }) {
  const textOf = useMarkText();
  const mark = chatMark(part);
  return mark && <span className={`shrink-0 text-sm ${TONE[PART[mark.tone]]}`}>{textOf(mark)}</span>;
}

/** What was written and not sent, while another one is looked at. */
const drafts = new Map<string, string>();

function OneAgent({ id, focus, back = null, ...p }: Shared & { id: string; focus: boolean; /** The repo it works in, when that is another one: the way back goes there. */ back?: string | null }) {
  const { client, data, show } = p;
  const { data: h, error } = useAnswer(client, "helpers.get", { threadId: data.thread.id, helperId: id }, ["helpers"]);
  // The page has all of it, or not even its beginning.
  const here = data.items.some((i) => i.id === id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-1 border-b border-line px-5 pt-2 pb-3">
        <button type="button" autoFocus={focus} onClick={() => show({ agent: null })} className="flex min-h-8 items-center gap-2 self-start text-sm text-quiet hover:text-ink">
          <Icon name="back" size={14} />
          {back === null ? "All agents" : `The agent in ${back}`}
        </button>
        {h ? (
          <>
            <Title h={h} client={client} threadId={data.thread.id} connected={p.connected} />
            <p className="text-quiet [overflow-wrap:anywhere]">{taskText(h)}</p>
            {h.before !== null && (
              <button type="button" onClick={() => show({ agent: h.before })} className="min-h-8 self-start text-sm text-accent hover:underline">
                It goes on from here: open what it did before
              </button>
            )}
          </>
        ) : error ? (
          <ErrorText>{error}</ErrorText>
        ) : (
          <p className="text-quiet">Loading…</p>
        )}
      </header>
      {h && (here ? <Work {...p} h={h} items={data.items} /> : <OldWork {...p} h={h} />)}
      {h && <Box {...p} h={h} />}
    </div>
  );
}

function Title({ h, client, threadId, connected }: { h: HelperView; client: WsClient; threadId: string; connected: boolean }) {
  const clockNow = useNow(1000);
  const now = use(Past) ? null : clockNow;
  const stop = useAction({ again: true });
  const providers = useProviders(client);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {h.title.includes(": ") && <Face name={h.title} />}
        <h2 className="text-lg font-medium">{h.title}</h2>
        <HelperState helper={h} />
        <ModelMark providers={providers} model={h.model} className="text-sm!" />
        <span className="text-sm text-quiet tabular-nums">{usedText(h, now)}</span>
        {isWorking(h) && (
          <Button className="ml-auto" title="Only this agent stops. The main agent goes on." disabled={h.stopping || stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("helpers.stop", { threadId, helperId: h.id }))}>
            {h.stopping ? "Stopping…" : "Stop this agent"}
          </Button>
        )}
      </div>
      <ErrorText>{stop.error}</ErrorText>
    </>
  );
}

/** From further back than what the page has of the chat. */
function OldWork(p: Shared & { h: HelperView }) {
  const { data, error } = useAnswer(p.client, "helpers.items", { threadId: p.data.thread.id, helperId: p.h.id }, ["helpers"]);
  if (!data) return <div className="min-h-0 flex-1 px-5 py-4">{error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}</div>;
  return <Work {...p} items={data.items} />;
}

function Work({ client, data, connected, show, h, items }: Shared & { h: HelperView; items: readonly Item[] }) {
  const { thread } = data;
  const works = isWorking(h);
  const past = use(Past);
  const rows = useMemo(() => helperRows(items, h.id, h.notes, works), [items, h.id, h.notes, works]);
  const opener = useMemo(() => ({ folder: thread.worktreePath, open: (path: string, at: number | null) => show({ page: "code", open: path, at }) }), [thread.worktreePath, show]);
  // An answer from while it worked stands where it came.
  const written = new Set(rows.flatMap((r) => (r.kind === "talk" ? r.letters.map((l) => l.text) : [])));
  const later = h.asked.find((a) => a.answer !== null && !written.has(a.answer))?.answer;
  const { prompt, result, lastAction } = (items.find((i) => i.id === h.id) as Item<HelperPayload>).payload;
  return (
    <Scroller asking={h.state === "needs"} working={works} older={null}>
      <div className="flex flex-col gap-1">
        <More title={h.woken ? "What the main agent wrote to it" : "What it was asked"}>
          <Reply text={prompt} />
        </More>
        <More title="About this agent">
          <Facts h={h} used={usedWords(items.filter((i) => i.parentItemId === h.id).map((item) => ({ item, asked: null })))} />
        </More>
      </div>
      <OpenPath value={thread.worktreePath === null ? null : opener}>
        <OfChat client={client} threadId={thread.id} peek={false} open={(artifact) => show({ tab: "artifacts", artifact, version: null })}>
          <Rows client={client} rows={rows} data={data} connected={connected} clone={null} takeBack={null} onOpenPull={() => show({ tab: "pull" })} onOpenChanges={() => show({ tab: "changes" })} onOpenPlan={(plan) => show({ tab: "plan", plan })} onOpenAgent={(agent) => show({ agent })} />
        </OfChat>
      </OpenPath>
      {rows.length === 0 && !works && !result && <p className="text-quiet">It did nothing.</p>}
      {works && (
        <p className="flex items-center gap-3 text-sm text-quiet">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${h.state === "needs" ? "bg-ask" : "animate-pulse bg-good motion-reduce:animate-none"}`} />
          <span className="min-w-0 truncate">{past ? (h.state === "needs" ? "Waited for your answer" : "Was working") : h.state === "needs" ? "Waits for your answer" : h.stopping ? "Stops at its next step" : (lastAction ?? "Working")}</span>
        </p>
      )}
      {result && (
        <section>
          <h3 className="mb-1.5 text-sm font-medium text-quiet">Its answer to the main agent</h3>
          <Reply text={result} />
        </section>
      )}
      {later && (
        <section>
          <h3 className="mb-1.5 text-sm font-medium text-quiet">Then the main agent answered, and it went on</h3>
          <Reply text={later} />
        </section>
      )}
    </Scroller>
  );
}

const More = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <details className="group">
    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-sm text-quiet hover:text-ink">
      {title}
      <Icon name="right" size={13} className="group-open:rotate-90" />
    </summary>
    <div className="mt-1 border-l border-line pl-4">{children}</div>
  </details>
);

function Box({ client, data, connected, h }: Shared & { h: HelperView }) {
  const [text, setText] = useState(() => drafts.get(h.id) ?? "");
  const change = (words: string) => {
    drafts.set(h.id, words);
    setText(words);
  };
  const tell = useOnce();
  const field = useRef<HTMLTextAreaElement>(null);
  // Enter sends too, so it stays in the box for the next one.
  const sent = useRef(false);
  useEffect(() => {
    if (!tell.busy && sent.current) field.current?.focus();
    sent.current = tell.busy;
  }, [tell.busy]);
  if (data.thread.archivedAt !== null) return <p className="border-t border-line px-5 py-3.5 text-sm text-quiet">This chat is archived. Bring it back to write to its agents.</p>;
  const off = text.trim() === "" || tell.busy || !connected;
  const { hint, send } = boxText(h);
  const go = () =>
    tell.run(async (commandId) => {
      await client.request("helpers.tell", { threadId: data.thread.id, helperId: h.id, text, commandId });
      change("");
    });
  return (
    <footer className="px-5 pt-2 pb-3">
      <form
        className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!off) go();
        }}
      >
        <ErrorText>{tell.error}</ErrorText>
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-card px-3 pt-3 pb-2.5 focus-within:border-edge">
          <textarea
            ref={field}
            aria-label={`Message to ${h.title}`}
            aria-describedby="to-agent"
            placeholder={`Message to ${h.title}`}
            rows={1}
            value={text}
            readOnly={tell.busy}
            onChange={(e) => {
              tell.fresh();
              change(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              if (!off) go();
            }}
            className="field-sizing-content max-h-[30vh] resize-none bg-transparent px-1.5 text-base outline-none placeholder:text-quiet"
          />
          <div className="flex flex-wrap items-end justify-end gap-x-3 gap-y-2">
            <p id="to-agent" className="min-w-0 flex-1 basis-56 px-1.5 text-xs text-quiet">
              {hint}
            </p>
            <Button type="submit" disabled={off}>
              {send}
            </Button>
          </div>
        </div>
      </form>
    </footer>
  );
}

function Facts({ h, used }: { h: HelperView; used: string }) {
  const rows: [string, string][] = [
    ["Works on", h.files.join(", ") || "No file changed"],
    ["Used", used || "Nothing yet"],
    ["Was given", [h.hadPlan ? "The plan" : null, h.rules === 1 ? "1 rule" : `${h.rules} rules`].filter(Boolean).join(", ")],
    ["Guardrails", h.never.length + h.ask.length === 0 ? "Same as this chat" : [h.never.length > 0 && `Never: ${h.never.join(", ")}`, h.ask.length > 0 && `Asks first: ${h.ask.join(", ")}`].filter(Boolean).join(". ")],
    ["Cost", h.dollars === null ? (isWorking(h) ? "Counted when the whole answer is done" : "Not known") : h.dollars < 0.01 ? "Less than $0.01" : `About $${h.dollars.toFixed(2)}`],
  ];
  return (
    <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2">
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-quiet">{name}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
