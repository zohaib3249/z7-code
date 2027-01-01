import { createContext, memo, use, useCallback, useDeferredValue, useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import { pageOf, readPicked } from "../../../../shared/pageComment.ts";
import { fullName } from "../../../../shared/agentNames.ts";
import { MODE_NAMES } from "../../../../shared/modes.ts";
import { planOf } from "../../../../shared/plan.ts";
import { STATE } from "../../../../shared/states.ts";
import type { Attachment, CloneView, HelperPayload, Item, LineComment, TodoListPayload, ToolPayload } from "../../../../shared/protocol.ts";
import { clock } from "../../../../shared/clock.ts";
import { atText } from "../../../../shared/limits.ts";
import { type LaterMark, whenText } from "../../../../shared/later.ts";
import { taskText } from "../../logic/helpers.ts";
import { countText } from "../../logic/later.ts";
import { isStill } from "../../logic/look.ts";
import { markdownOptions } from "../../logic/markdown.ts";
import { isActive, wentBy, workSummary, type Step, type TimelineRow } from "../../logic/timeline.ts";
import { FRESH_MS, nextShown, WRITE_MS, writtenUpTo } from "../../logic/written.ts";
import { tokensText } from "../../logic/tokens.ts";
import { visible } from "../../logic/tools.ts";
import { outcomeOf, sourceOf, sourcesOf, stepIcon, stepTitle } from "../../logic/used.ts";
import { OpenPath } from "../../logic/paths.ts";
import { readQuotes } from "../../logic/quoted.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { AutoRow } from "../auto/InChat.tsx";
import { ArtifactCard } from "../artifacts/Card.tsx";
import { Files } from "../Attached.tsx";
import { InAndOut } from "./Output.tsx";
import { Button, ErrorText, Exact, IconButton } from "../bits.tsx";
import { Past, useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { SavedDialog } from "../settings/SavedMessages.tsx";
import { AskCard } from "./AskCard.tsx";
import { Getting, TryAgain } from "./Getting.tsx";
import { Given } from "./Given.tsx";
import { Live } from "./Live.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { Changed } from "./Changed.tsx";
import { DoCard } from "./DoCard.tsx";
import { Face, Talk } from "./Talk.tsx";
import { AnswerEnd, CopyText } from "./AnswerEnd.tsx";

/** What Auto decided to do. */
const WAYS = {
  answer: "Looks and answers",
  brainstorm: "Thinks it through with you",
  ask: "Asks first",
  plan: "Plans first",
  investigate: "Finds it out",
  debug: "Looks for the cause",
  code: "Makes the change",
  ui: "Works on the page",
} as const;

/** The chat's folder: files in it are named from there. */
const Folder = createContext<string | null>(null);
/** Asks for a step with its whole answer. */
const LoadStep = createContext<(item: Item) => Promise<Item>>(async (item) => item);
/** The message the page goes to: what it is folded away in opens. */
export const JumpTo = createContext<string | null>(null);
const holds = (rows: readonly TimelineRow[], id: string): boolean => rows.some((r) => ("item" in r && r.item.id === id) || r.kind === "woken" && r.key === id || ("rows" in r && holds(r.rows, id)));
/** Shows a helper in Agents, beside the chat. */
export const OpenAgent = createContext<(id: string) => void>(() => {});

/** The button under what Claude offered. Null = nothing can be connected in this chat. */
export const ConnectRepo = createContext<{ has: (repo: string) => boolean; open: (repo: string) => void } | null>(null);

function Offer({ repo, why }: { repo: string; why: string }) {
  const connect = use(ConnectRepo);
  const name = repo.split("/").at(-1)!;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-card px-4 py-3">
      <p className="min-w-48 flex-1 [overflow-wrap:anywhere]">
        This needs a change in <span className="font-medium">{name}</span>.{why && <span className="text-quiet"> {visible(why)}</span>}
      </p>
      {connect && (connect.has(name) ? <span className="text-sm text-good">Connected</span> : <Button onClick={() => connect.open(repo)}>Connect {name}</Button>)}
    </div>
  );
}

const PLAN_STATE = { open: null, replaced: null, started: "Started", refused: "You said no" };
const NOTE = { quiet: "text-quiet", busy: "text-quiet", bad: "text-bad" };

export function Rows({ client, rows, data, connected, clone, takeBack, onOpenChanges, onOpenPull, onOpenPlan, onOpenAgent }: { client: WsClient; rows: readonly TimelineRow[]; data: ThreadData; connected: boolean; /** Set while its repo is not on this computer. */ clone: CloneView | null; takeBack: ReactNode; onOpenChanges: () => void; onOpenPull: () => void; onOpenPlan: (version: number) => void; onOpenAgent: (id: string) => void }) {
  const past = use(Past);
  const who = useWho();
  const load = useCallback(async (item: Item) => (await client.request("thread.step", { threadId: item.threadId, itemId: item.id })).item, [client]);
  const mayFork = connected && data.thread.partOf === null && !data.runs.some((run) => isActive(run) || run.status === "queued");
  const show = (r: TimelineRow): ReactNode => {
    switch (r.kind) {
      case "user":
        return <Mine key={r.key} client={client} item={r.item} />;
      case "text":
        return (
          <div key={r.key} data-item={r.item.id} className="group/said relative">
            <Written item={r.item} />
            {/* In the margin, so it covers nothing. */}
            <CopyText text={r.item.text!} className="absolute top-0.5 -right-5 h-6! w-5! opacity-0 group-hover/said:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" />
          </div>
        );
      case "work":
        return <Work key={r.key} steps={r.steps} />;
      case "skill":
        return (
          <p key={r.key} className="text-sm text-quiet">
            {r.running ? "Opens" : "Used"} skill <span className="text-ink">{r.name}</span>
          </p>
        );
      case "page":
        return (
          <p key={r.key} className="text-sm text-quiet">
            Read page <span className="text-ink">{r.name}</span>
          </p>
        );
      case "plan":
        return (
          <button key={r.key} type="button" onClick={() => onOpenPlan(r.plan.version)} className="flex max-w-full items-center gap-2 self-start text-left text-sm text-quiet hover:text-ink">
            <span className="shrink-0 text-ink">{r.plan.by === "you" ? "You changed the plan" : r.plan.version === 1 ? "Plan" : `Plan, version ${r.plan.version}`}</span>
            <span className="truncate">{r.plan.title}</span>
            {PLAN_STATE[r.plan.state] && <span className="shrink-0 text-sm">{PLAN_STATE[r.plan.state]}</span>}
            <Icon name="right" size={13} />
          </button>
        );
      case "artifact":
        return <ArtifactCard key={r.key} id={r.id} title={r.title} />;
      case "way": {
        return (
          <p key={r.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-quiet">
            <span className="font-medium text-ink">{WAYS[r.way]}</span>
            <span className="[overflow-wrap:anywhere]">{r.why}</span>
            {r.repos.length > 1 && <span className="[overflow-wrap:anywhere]">Repos: {r.repos.join(", ")}</span>}
          </p>
        );
      }
      case "switch":
        return (
          <p key={r.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-quiet">
            <span className="font-medium text-ink">{r.yes ? "Switched to" : "Suggested"} {r.to}</span>
            <span className="[overflow-wrap:anywhere]">{r.why}{!r.yes && " It stayed as it was."}</span>
          </p>
        );
      case "offer":
        return <Offer key={r.key} repo={r.repo} why={r.why} />;
      case "helper":
        return <Helper key={r.key} item={r.item} steps={r.steps} />;
      case "talk":
        return <Talk key={r.key} letters={r.letters} />;
      case "steps":
        return <Steps key={r.key} todos={r.todos} live={r.live} />;
      case "ask":
        return <AskCard key={r.key} client={client} item={r.item} connected={connected} />;
      case "question":
        return <QuestionCard key={r.key} client={client} item={r.item} connected={connected} />;
      case "changes":
        return <Changed key={r.key} client={client} run={r.run} files={r.files} card={r.card === "coming" && !data.rest ? null : r.card} connected={connected} onOpen={onOpenChanges} />;
      case "until":
        return (
          <p key={r.key} className="flex items-center gap-3 text-xs text-quiet before:flex-1 before:border-t before:border-line after:flex-1 after:border-t after:border-line">
            {r.text}
          </p>
        );
      case "used":
        return <AnswerEnd key={r.key} client={client} run={r.run} said={r.said} mayFork={mayFork} />;
      case "auto":
        return <AutoRow key={r.key} text={r.text} line={r.line} openPull={onOpenPull} openChanges={onOpenChanges} />;
      case "do":
        return <DoCard key={r.key} client={client} view={r.view} here={r.here} connected={connected} />;
      case "woken":
        return (
          <p key={r.key} data-item={r.key} className="text-sm text-quiet [overflow-wrap:anywhere]" title={visible(r.text)}>
            <span className="font-medium text-ink">Looks again, as planned</span> {[clock(new Date(r.at)), countText(r.mark)].filter(Boolean).join(", ")}
            {r.mark.why && <>. {visible(r.mark.why)}</>}
          </p>
        );
      case "quiet":
        return (
          <Fold
            key={r.key}
            rows={r.rows}
            title={
              <>
                <span className="text-ink">Looked {r.count} times, nothing new</span>
                <span>Last {/^\d/.test(whenText(new Date(r.last), new Date())) ? `at ${whenText(new Date(r.last), new Date())}` : whenText(new Date(r.last), new Date())}</span>
              </>
            }
          >
            {() => <div className="flex flex-col gap-4 py-2">{r.rows.map(show)}</div>}
          </Fold>
        );
      case "given":
        return <Given key={r.key} client={client} threadId={data.thread.id} part={r.part} text={r.text} connected={connected} open={onOpenAgent} />;
      case "note":
        if (r.action === "start" && clone) return <Getting key={r.key} clone={clone} />;
        if (r.tone === "busy" && !past) {
          const run = data.runs.find((x) => r.key === `${x.id}:note`);
          const words = r.action !== "start" ? (r.text.startsWith("Checking") ? r.text : null) : data.thread.worktreeState === "creating" ? "Making a separate copy of the repo" : "Getting ready";
          if (run) return <Live key={r.key} data={data} run={run} who={who} words={words} open={onOpenAgent} />;
        }
        return (
          <div key={r.key} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm [overflow-wrap:anywhere] ${NOTE[r.tone]}`}>
            {r.tone === "busy" && <span aria-hidden className={`size-2 animate-pulse rounded-full bg-good`} />}
            <span className="whitespace-pre-wrap">{r.tone === "busy" && past ? `${who} was working when this was last seen.` : r.text}</span>
            {r.action === "again" && <TryAgain client={client} threadId={data.thread.id} connected={connected} clone={clone} takeBack={takeBack} />}
            {r.action === "stop-limit" && <GoesOn client={client} threadId={data.thread.id} at={data.runs.find((run) => r.key === `${run.id}:note`)?.usageLimitResetAt ?? null} connected={connected} />}
          </div>
        );
      case "part":
        return (
          <Fold
            key={r.key}
            rows={r.rows}
            title={
              <>
                <span className="text-ink">{MODE_NAMES[r.mode]}</span>
                {r.about && <span>{r.about}</span>}
              </>
            }
          >
            {() => <div className="flex flex-col gap-4 py-2">{r.rows.map(show)}</div>}
          </Fold>
        );
    }
  };
  return (
    <OpenAgent value={onOpenAgent}>
      <LoadStep value={load}>
        <Folder value={data.thread.worktreePath}>{rows.map(show)}</Folder>
      </LoadStep>
    </OpenAgent>
  );
}

/** Beside what a limit stopped: when it goes on. */
function GoesOn({ client, threadId, at, connected }: { client: WsClient; threadId: string; at: string | null; connected: boolean }) {
  const stop = useAction();
  const itself = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings.goOnAfterReset;
  const hold = useAnswer(client, "limits.chat", { threadId }, ["limits", "settings"]).data?.hold;
  if (itself === undefined || hold === undefined) return null;
  if (hold?.ends && at === null) return <span>It goes on by itself once {hold.ends}.</span>;
  // The message box says when, and lets the user choose (`Limited` in Write.tsx).
  if (hold === null && at !== null) return null;
  if (at === null || !itself) return <span>It goes on when you say so.</span>;
  return (
    <>
      <span>It goes on by itself {atText(at, Date.now())}.</span>
      <Button disabled={stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("thread.stop", { threadId }))}>
        Don't go on by itself
      </Button>
      <ErrorText>{stop.error}</ErrorText>
    </>
  );
}

const Mine = memo(function Mine({ client, item }: { client: WsClient; item: Item }) {
  const { attachments = [], comments: all = [], note, later } = (item.payload ?? {}) as { later?: LaterMark; attachments?: Attachment[]; comments?: LineComment[]; /** To an agent: whether it read it. */ note?: string };
  const comments = all.filter((c) => pageOf(c.path) === null);
  const [saving, setSaving] = useState(false);
  return (
    <div data-item={item.id} className="flex max-w-[min(480px,90%)] flex-col items-end gap-2 self-end">
      {item.text && (
        <div className="group/said relative rounded-xl bg-said px-4 py-2.5 text-base whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="sr-only">You: </span>
          {readQuotes(item.text).map((p, i) =>
            p.from === null ? (
              <p key={i}>{p.text}</p>
            ) : (
              <blockquote key={i} className="my-1.5 max-h-48 overflow-auto border-l-2 border-edge pl-3 text-sm text-quiet">
                {p.from !== "" && <span className="block text-xs font-medium">{p.from}</span>}
                {p.text}
              </blockquote>
            ),
          )}
          <span className="absolute top-1.5 right-full mr-1 flex opacity-0 group-hover/said:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <IconButton icon="bookmark" label="Save this message to use again" className="size-7!" onClick={() => setSaving(true)} />
            <CopyText text={item.text} className="size-7!" />
          </span>
        </div>
      )}
      {saving && <SavedDialog client={client} text={item.text ?? ""} onClose={() => setSaving(false)} />}
      {all.map((c) =>
        pageOf(c.path) === null ? null : (
          <div key={c.id} className="flex flex-col gap-1.5 rounded-lg bg-raised px-3 py-2 text-base [overflow-wrap:anywhere]">
            <p className="text-sm text-quiet" title={`On ${pageOf(c.path)}${c.side === "old" ? ", as it was before" : ""}`}>
              {readPicked(c.code).name}
            </p>
            <p className="whitespace-pre-wrap">{c.text}</p>
          </div>
        ),
      )}
      <Files files={attachments} adding={[]} />
      {comments.length > 0 && (
        <ul aria-label="Comments on lines" className="flex w-full flex-col gap-1.5 rounded-lg border border-line px-3 py-2 text-sm">
          {comments.map((c) => (
            <li key={c.id} className="[overflow-wrap:anywhere]">
              {planOf(c.path) === null ? (
                <span className="font-mono text-xs text-quiet">
                  {c.path}, line {c.line}
                </span>
              ) : (
                <span className="text-xs text-quiet">Plan, “{c.code}”</span>
              )}
              <p className="whitespace-pre-wrap">{c.text}</p>
            </li>
          ))}
        </ul>
      )}
      {later && <p className="px-1 text-right text-xs text-quiet">{["Sent at its time", countText(later)].filter(Boolean).join(", ")}</p>}
      {note && <p className="px-1 text-right text-xs text-quiet">{note}</p>}
    </div>
  );
});

/** An answer as it is written. Some programs hand over a whole paragraph at once; that is shown letter by letter too. */
function Written({ item }: { item: Item }) {
  const text = item.text ?? "";
  const [shown, setShown] = useState(() => (isStill() || Date.now() - Date.parse(item.createdAt) > FRESH_MS ? text.length : 0));
  // What was all there when the chat was opened stays; only what comes is written.
  const more = shown < text.length;
  useEffect(() => {
    if (!more) return;
    const timer = setInterval(() => setShown((n) => (document.hidden || isStill() ? text.length : nextShown(n, text))), WRITE_MS);
    return () => clearInterval(timer);
  }, [more, text]);
  const now = more ? text.slice(0, shown) : text;
  return more || item.status === "running" ? <Growing text={now} /> : <Reply text={now} />;
}

const Piece = memo(function Piece({ text }: { text: string }) {
  return <Markdown {...markdownOptions}>{text}</Markdown>;
});
/** It changes many times in a second, so what is done stays as it is and only the last part is formatted again. */
function Growing({ text }: { text: string }) {
  const shown = useDeferredValue(text);
  const done = writtenUpTo(shown);
  return (
    <div className="prose-chat text-base">
      <Piece text={shown.slice(0, done)} />
      <Piece text={shown.slice(done)} />
    </div>
  );
}

export const Reply = memo(function Reply({ text }: { text: string }) {
  // Long text that grows fast may lag a moment behind instead of blocking the page.
  const shown = useDeferredValue(text);
  return (
    <div className="prose-chat text-base">
      <Markdown {...markdownOptions}>{shown}</Markdown>
    </div>
  );
});

/** One quiet line that opens. What is inside is only made then. */
function Fold({ title, mark, beside, apart = false, rows, children }: { /** That button stands at the far end. */ apart?: boolean; title: ReactNode; mark?: ReactNode; /** A button of its own, next to the one that opens. */ beside?: ReactNode; /** What is in it, when messages are. */ rows?: readonly TimelineRow[]; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  const to = use(JumpTo);
  const wanted = to !== null && rows !== undefined && holds(rows, to);
  if (wanted && !open) setOpen(true);
  return (
    <div className="flex min-w-0 flex-col">
      <div className={`group/fold flex max-w-full items-center gap-1 ${apart ? "" : "self-start"}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`flex min-h-7 min-w-0 items-center gap-2 text-left text-sm text-quiet hover:text-ink ${apart ? "flex-1" : ""}`}>
          {title}
          {mark}
          <Icon name={open ? "down" : "right"} size={13} />
        </button>
        {beside}
      </div>
      {open && <div className="flex min-w-0 flex-col gap-1 border-l border-line pl-3.5">{children()}</div>}
    </div>
  );
}

function stepMark({ item, asked }: Step): { text: string; bad: boolean } | null {
  if (asked === "waiting") return { text: STATE.needs, bad: false };
  if (asked === "refused") return { text: "Not allowed", bad: true };
  if (item.status === "running" || item.status === "pending") return { text: STATE.working, bad: false };
  if (item.status === "failed") return { text: STATE.failed, bad: true };
  return item.status === "cancelled" ? { text: STATE.stopped, bad: false } : null;
}
const Mark = ({ step }: { step: Step }) => {
  const past = use(Past);
  const mark = stepMark(step);
  // Nobody knows if it still does.
  return mark && !(past && mark.text === STATE.working) && <span className={`shrink-0 text-sm ${mark.bad ? "text-bad" : mark.text === STATE.needs ? "text-ask" : ""}`}>{mark.text}</span>;
};

const titleOf = ({ item }: Step, folder: string | null): string => {
  if (item.type === "reasoning") return "Thinking";
  if (item.type === "assistant_message") return item.text ?? "";
  const { tool, input, page } = item.payload as ToolPayload;
  return page ? `Read page ${page}` : stepTitle(tool, input, folder);
};

/** What was asked besides files and commands: the code map, memory, the user's servers. */
function Sources({ steps }: { steps: readonly Step[] }) {
  return sourcesOf(steps).map((s) => (
    <span key={s.name} title={`${s.from === "server" ? `The MCP server ${s.name}` : s.from === "plugin" ? `The plugin ${s.name}` : s.name}: asked ${s.times === 1 ? "once" : `${s.times} times`}${s.failed === 0 ? "" : `, ${s.failed} did not work`}`} className="inline-flex shrink-0 items-center gap-1 rounded-md bg-raised px-1.5 py-px text-xs text-ink">
      <Icon name={s.icon} size={12} className="text-quiet" />
      {s.name}
      {s.times > 1 && <span className="text-quiet tabular-nums">{s.times}×</span>}
      {s.failed > 0 && <span className="text-bad">{s.failed === s.times ? "failed" : `${s.failed} failed`}</span>}
    </span>
  ));
}

/** The line of a step: a sign for its kind, the source by name, and what it did. */
function StepTitle({ step }: { step: Step }) {
  const { item } = step;
  const folder = use(Folder);
  const source = item.type === "reasoning" || item.type === "assistant_message" ? null : sourceOf((item.payload as ToolPayload).tool);
  return (
    <>
      <Icon name={stepIcon(step)} size={14} />
      {source && <span className="max-w-[40%] shrink-0 truncate text-ink">{source.name}</span>}
      <span className={source || item.type === "reasoning" ? "truncate" : "truncate font-mono text-sm"}>{titleOf(step, folder)}</span>
    </>
  );
}

const Work = memo(
  function Work({ steps }: { steps: readonly Step[] }) {
    const now = steps.findLast((s) => s.item.status === "running" || s.item.status === "pending");
    const refused = steps.filter((s) => s.asked === "refused").length;
    if (steps.length === 1) return <StepLine step={steps[0]!} />;
    return (
      <Fold
        title={
          now ? (
            <StepTitle step={now} />
          ) : (
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="max-w-full truncate">{workSummary(steps)}</span>
              <Sources steps={steps} />
            </span>
          )
        }
        mark={now ? <Mark step={now} /> : refused > 0 ? <span className="shrink-0 text-sm text-bad">{refused === 1 ? "1 not allowed" : `${refused} not allowed`}</span> : undefined}
      >
        {() => <StepLines steps={steps} />}
      </Fold>
    );
  },
  (a, b) => a.steps.length === b.steps.length && a.steps.every((s, i) => s.item === b.steps[i]!.item && s.asked === b.steps[i]!.asked),
);

/** So many of the steps are drawn at first, and with each press. */
const STEPS = 200;
/** The newest ones; those before them on a press. */
function StepLines({ steps }: { steps: readonly Step[] }) {
  // Counted from the start, so nothing goes away above while new ones come.
  const [first, setFirst] = useState(() => (steps.length > STEPS * 1.5 ? steps.length - STEPS : 0));
  return (
    <>
      {first > 0 && (
        <Button look="quiet" className="self-start px-2!" onClick={() => setFirst(Math.max(0, first - STEPS))}>
          Show {first > STEPS ? `${STEPS} of ${first.toLocaleString("en")}` : first} earlier {first === 1 ? "step" : "steps"}
        </Button>
      )}
      {steps.slice(first).map((s) => (
        <StepLine key={s.item.id} step={s} />
      ))}
    </>
  );
}

const StepLine = memo(function StepLine({ step }: { step: Step }) {
  const { item } = step;
  if (item.type === "assistant_message") return <Reply text={item.text ?? ""} />;
  if (item.type === "subagent") return <Helper item={item as Item<HelperPayload>} steps={[]} />;
  const outcome = item.type === "reasoning" ? null : outcomeOf(item);
  return (
    <div className="flex min-w-0 flex-col">
      <Fold
        beside={<OpenStep item={item} />}
        title={<StepTitle step={step} />}
        mark={
          <>
            {outcome && !outcome.bad && <span className="shrink-0 text-xs tabular-nums">{outcome.text}</span>}
            <Mark step={step} />
          </>
        }
      >
        {() => (item.type === "reasoning" ? <Reply text={item.text ?? ""} /> : <Details item={item as Item<ToolPayload>} />)}
      </Fold>
      {outcome?.bad && <p className="pb-1 pl-[22px] text-xs text-bad [overflow-wrap:anywhere]">{outcome.text}</p>}
    </div>
  );
}, (a, b) => a.step.item === b.step.item && a.step.asked === b.step.asked);

/** The file a step is about, in the editor. */
function OpenStep({ item }: { item: Item }) {
  const opener = use(OpenPath);
  const { tool, input } = item.payload as Partial<ToolPayload>;
  const file = input?.file_path;
  const { folder } = opener ?? {};
  if (!opener || !folder || (tool !== "Read" && tool !== "Edit" && tool !== "Write") || typeof file !== "string" || !file.startsWith(`${folder}/`)) return null;
  const path = file.slice(folder.length + 1);
  return <IconButton icon="open" label={`Open ${path} in Code`} className="size-7! opacity-0 group-hover/fold:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" onClick={() => opener.open(path, typeof input?.offset === "number" ? input.offset : null)} />;
}

function Details({ item }: { item: Item<ToolPayload> }) {
  const who = useWho();
  const { tool, rules = [] } = item.payload;
  const source = sourceOf(tool);
  return (
    <div className="flex flex-col gap-3 py-1 text-sm">
      {source?.from && <p className="text-quiet">{source.from === "server" ? "MCP server" : "Plugin"} {source.name}, tool {visible(tool.replace(/^mcp__.+?__/, ""))}</p>}
      {rules.length > 0 && <p className="text-quiet">{who} was shown what is written about this file: {rules.join(", ")}</p>}
      <InAndOut item={item} load={use(LoadStep)} folder={use(Folder)} page={(text) => <Reply text={text} />} />
    </div>
  );
}

function Steps({ todos, live }: { todos: TodoListPayload["todos"]; live: boolean }) {
  const next = todos.find((t) => t.status === "pending");
  return (
    <ol aria-label="Steps">
      {todos.map((t, i) => (
        <li key={t.id ?? i} className="flex min-h-7 items-center gap-2.5 text-sm">
          <span className="flex w-[15px] shrink-0 items-center justify-center">
            {t.status === "completed" ? <Icon name="check" size={15} className="text-good" /> : <span className={`size-2 rounded-full ${t.status === "in_progress" ? `bg-good ${live ? "animate-pulse" : ""}` : "bg-edge"}`} />}
          </span>
          <span className="sr-only">{t.status === "completed" ? "Done: " : t.status === "in_progress" ? "Now: " : "To do: "}</span>
          <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${t.status === "pending" ? "text-quiet" : ""}`}>{t.text}</span>
          <span className="shrink-0 text-sm text-quiet">{t.lines ? `${t.lines} ${t.lines === 1 ? "line" : "lines"}` : t === next ? "Next" : ""}</span>
        </li>
      ))}
    </ol>
  );
}

/** A helper Claude called: its task and state in one line, everything it did when it is opened. */
function Helper({ item, steps }: { item: Item<HelperPayload>; steps: readonly Step[] }) {
  const title = fullName(item.payload);
  const { who, woken, prompt, result, lastAction, actions, dollars, tokens } = item.payload;
  const running = item.status === "running";
  const past = use(Past);
  const open = use(OpenAgent);
  const needsYou = steps.some((s) => s.asked === "waiting");
  const state = needsYou ? STATE.needs : running ? (past ? "Was working" : (lastAction ?? STATE.working)) : item.status === "failed" ? STATE.failed : item.status === "cancelled" ? STATE.stopped : STATE.finished;
  const cost = dollars === null ? null : dollars < 0.01 ? "under $0.01" : `about $${dollars.toFixed(2)}`;
  const by = wentBy(steps);
  const used = tokens?.reduce((n, t) => n + t.input + t.output + t.cacheWritten + t.cacheRead, 0) ?? 0;
  return (
    <section data-helper="" aria-label={`Helper: ${title}`} className="rounded-lg border border-line bg-card px-3 py-1.5 has-[+[data-helper]]:rounded-b-none [[data-helper]+&]:-mt-4 [[data-helper]+&]:rounded-t-none [[data-helper]+&]:border-t-0">
      <Fold
        apart
        beside={
          <Button look="quiet" aria-label={`Open ${title} beside the chat`} className="-mr-1 min-h-7! px-2!" onClick={() => open(item.id)}>
            Open
          </Button>
        }
        title={
          <>
            {running ? <span aria-hidden className="mx-[3.5px] size-2 shrink-0 animate-pulse rounded-full bg-good" /> : <Icon name={item.status === "completed" ? "check" : "close"} size={15} className={item.status === "completed" ? "text-good" : item.status === "failed" ? "text-bad" : ""} />}
            {who && <Face name={title} small />}
            <span className="shrink-0 text-ink">{title}</span>
            <span className="truncate">{taskText(item.payload)}</span>
          </>
        }
      >
        {() => (
          <div className="flex flex-col gap-2 pb-2">
            {prompt !== "" && (
              <Fold title={woken ? "What the main agent wrote to it" : "What it was asked"}>{() => <Reply text={prompt} />}</Fold>
            )}
            <StepLines steps={steps} />
            {steps.length === 0 && running && <p className="text-quiet">It has not done anything yet.</p>}
            {result && (
              <div>
                <p className="mb-1 text-xs text-quiet">Its answer</p>
                <Reply text={result} />
              </div>
            )}
          </div>
        )}
      </Fold>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-0.5 pl-[23px] text-xs text-quiet">
        <span className={state === STATE.finished ? "sr-only" : `truncate ${needsYou ? "text-ask" : item.status === "failed" ? "text-bad" : ""}`}>{state}</span>
        {actions > 0 && <span className="shrink-0">{actions === 1 ? "1 action" : `${actions} actions`}</span>}
        {used > 0 && <span className="shrink-0">{tokensText(used)}</span>}
        {cost && <span className="shrink-0">{cost}</span>}
        <Sources steps={steps} />
      </p>
      {by.length > 0 && <p className="pb-0.5 pl-[23px] text-xs text-quiet [overflow-wrap:anywhere]">Rules and skills it read: {by.join(", ")}</p>}
    </section>
  );
}
