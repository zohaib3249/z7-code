import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { planLines, planOf, planOnly, planPath, REPO_STATES, TEST_KINDS, type PlanFile, type PlanMove, type PlanVersion } from "../../../../shared/plan.ts";
import type { DiffLine, LineComment } from "../../../../shared/protocol.ts";
import { placeComments } from "../../logic/lineComments.ts";
import type { ChatView } from "../../logic/route.ts";
import { draftOf } from "../../logic/planDraft.ts";
import { age } from "../../logic/sidebar.ts";
import { isActive } from "../../logic/timeline.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Blank, Bones, Button, ErrorText } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Comment, CommentBox } from "./Changes.tsx";
import { WritePlan } from "./Decisions.tsx";
import { EditPlan, useDraft } from "./EditPlan.tsx";

export interface Props {
  client: WsClient;
  data: ThreadData;
  connected: boolean;
  place: ChatView;
  show: (patch: Partial<ChatView>) => void;
  open: (path: string, at?: number | null) => void;
  /** The chat comes into view where only one of both fits. */
  toChat: () => void;
}

/** What Claude wants to do. Nothing changes until the user starts it. */
export function PlanPanel(props: Props) {
  const { client, data, connected, place, show } = props;
  const { thread, runs } = data;
  const plans = useAnswer(client, "plans.get", { threadId: thread.id }, ["plans", "files"]);
  const draft = useDraft(thread.id);
  if (!plans.data) return plans.error ? <Blank title="The plan could not be loaded"><ErrorText>{plans.error}</ErrorText></Blank> : <div className="min-h-0 flex-1 px-5 py-4"><Bones /></div>;
  const { versions, moved } = plans.data;
  const newest = versions.at(-1);
  if (!newest) {
    const working = runs.some((r) => isActive(r) || r.status === "queued");
    return (
      <Blank title={working && thread.mode === "plan" ? "Claude is working on the plan" : "There is no plan yet"}>
        <p className="text-quiet">{working && thread.mode === "plan" ? "It shows up here when it is complete. No file changes before you start it." : "Claude writes down how it works now, how it will work, every change in the code and the tests. You change it or start it. No file changes before that."}</p>
        {!working && thread.archivedAt === null && <WritePlan client={client} threadId={thread.id} connected={connected} />}
      </Blank>
    );
  }
  const shown = versions.find((v) => v.version === place.plan) ?? newest;
  if (draft.value && thread.archivedAt === null && place.plan === null) return <EditPlan key={draft.value.itemId} {...props} newest={newest} from={versions.find((v) => v.itemId === draft.value!.itemId)} draft={draft.value} setDraft={draft.set} refresh={plans.refresh} />;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} role="region" aria-label="Plan">
        <div className="flex flex-col gap-3.5 px-5 py-4">
          {versions.length > 1 && (
            <Select
              aria-label="Version of the plan"
              className="self-start px-2.5! text-sm"
              value={String(shown.version)}
              onPick={(v) => show({ plan: Number(v) === newest.version ? null : Number(v) })}
              options={versions.toReversed().map((v) => ({ value: String(v.version), label: `Version ${v.version}${v === newest ? ", the newest" : ""}`, note: `${v.by === "you" ? "Changed by you, " : ""}${age(v.createdAt, Date.now())}` }))}
            />
          )}
          <Lines key={shown.itemId} {...props} plan={shown} isNewest={shown === newest} />
          {shown === newest && moved && moved.files.length > 0 && <Moved client={client} threadId={thread.id} itemId={newest.itemId} moved={moved} connected={connected && thread.archivedAt === null} toChat={props.toChat} />}
          <ErrorText>{plans.error}</ErrorText>
        </div>
      </div>
      {thread.archivedAt === null && (shown !== newest ? (
        <Older {...props} plan={shown} newest={newest} />
      ) : draft.value ? (
        <footer className={FOOT}>
          <p className="mr-auto text-sm text-quiet">Your own version is not saved yet.</p>
          <Button onClick={() => show({ plan: null })}>Go on editing</Button>
        </footer>
      ) : (
        <Decide {...props} plan={newest} edit={() => {
            draft.set(draftOf(newest));
            show({ plan: null });
          }}
        />
      ))}
    </>
  );
}

type Comments = Map<number, LineComment[]>;
const HEAD = "text-lg font-medium";
const PLACE = "font-mono text-xs leading-5 text-quiet [overflow-wrap:anywhere]";
const CODE = "overflow-x-auto rounded-md bg-raised px-3 py-2 font-mono text-xs leading-5 whitespace-pre!";

/** The plan as a document. Each part can be commented on where it stands. */
function Lines({ client, data: { thread }, plan, isNewest, open }: Props & { plan: PlanVersion; isNewest: boolean }) {
  const all = useAnswer(client, "comments.list", { threadId: thread.id }, ["comments"]).data?.comments;
  const [writing, setWriting] = useState<number | null>(null);
  const lines = useMemo(() => planLines(plan), [plan]);
  const places = useMemo(() => new Map(lines.map((l, i) => [l.key, i])), [lines]);
  const placed = useMemo((): Comments => {
    const rows = lines.map((l, i): DiffLine => ({ kind: "same", old: null, now: i, text: l.text }));
    // A comment on an older version goes with its line, if that is still there.
    return placeComments(rows, (all ?? []).filter((c) => (isNewest ? planOf(c.path) !== null : planOf(c.path) === plan.version)));
  }, [lines, all, plan.version, isNewest]);
  const canComment = isNewest && thread.archivedAt === null;
  const comment = (c: LineComment) => <Comment key={c.id} client={client} threadId={thread.id} comment={c} />;
  /** A part of the plan with what is written about it. `words` = how it looks, when that is more than its text. */
  const row = (key: string, look = "", words?: ReactNode, Tag: "p" | "h2" | "h4" | "div" = "p") => {
    const i = places.get(key) ?? -1;
    const line = lines[i];
    if (!line) return null;
    const start = (e: MouseEvent) => {
      if (!canComment || !getSelection()?.isCollapsed || (e.target as Element).closest("button, a")) return;
      setWriting(i);
    };
    return (
      <div key={key} className="flex min-w-0 flex-col gap-2">
        <div onClick={start} className={`group -mx-2 flex items-start gap-2 rounded-md px-2 ${canComment ? "cursor-pointer hover:bg-hover" : ""} ${writing === i ? "bg-hover" : ""}`}>
          <Tag className={`min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] ${look}`}>{words ?? (look === CODE ? line.text : coded(line.text))}</Tag>
          {canComment && (
            <button type="button" aria-label={`Comment on: ${line.text}`} title="Comment on this" onClick={() => setWriting(i)} className="mt-0.5 shrink-0 text-quiet opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100">
              <Icon name="comment" size={14} />
            </button>
          )}
        </div>
        {placed.get(i)?.map(comment)}
        {writing === i && <CommentBox client={client} threadId={thread.id} path={planPath(plan.version)} line={{ kind: "same", old: null, now: i, text: line.text }} onDone={() => setWriting(null)} />}
      </div>
    );
  };
  const bullets = (name: string, rows: readonly unknown[]) => (
    <ul className="flex list-disc flex-col gap-1 pl-4.5 marker:text-quiet">
      {rows.map((_, i) => (
        <li key={i}>{row(`${name}.${i}`)}</li>
      ))}
    </ul>
  );
  const flow = (title: string, name: "before" | "after", moves: readonly PlanMove[]) => (
    <Part title={title}>
      {moves.length === 0 ? (
        <p className="text-quiet">Nothing like it exists yet.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {moves.map((m, i) => (
            <li key={i} className="flex gap-2.5">
              <span className="min-w-3.5 shrink-0 text-quiet tabular-nums">{i + 1}</span>
              <div className="min-w-0 flex-1">
                {row(
                  `${name}.${i}`,
                  "",
                  <>
                    {coded(m.text)}
                    {m.at && <Place at={m.at} open={open} />}
                  </>,
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Part>
  );
  const { where, decided, repos, before, after, steps, tests, command, risks, open: unknown } = plan;
  return (
    <article className="@container flex max-w-[880px] flex-col gap-7">
      <header className="flex flex-col gap-1.5">
        {row("title", "text-xl font-medium", undefined, "h2")}
        {placed.get(-1)?.map((c) => (
          <div key={c.id} className="flex flex-col gap-1">
            <p className="text-xs text-quiet [overflow-wrap:anywhere]">About “{c.code}”, which is no longer in the plan</p>
            {comment(c)}
          </div>
        ))}
      </header>
      {(plan.summary || where || decided.length > 0 || repos.length > 0) && (
        <Part title="Context">
          {row("summary")}
          {where && <Named name="Where it is now">{row("where")}</Named>}
          {decided.length > 0 && <Named name="Decided">{bullets("decided", decided)}</Named>}
          {repos.length > 0 && (
            <Named name="Other repos that use it">
              <ul className="flex flex-col gap-2">
                {repos.map((r, i) => (
                  <li key={i}>
                    {row(
                      `repo.${i}`,
                      "",
                      <>
                        <span className="font-medium">{r.repo}</span> <span className={r.state === "works" ? "text-quiet" : "text-ask"}>{REPO_STATES[r.state]}</span>
                        <span className="block text-quiet">{coded([r.uses, r.why].filter(Boolean).map(sentence).join(" "))}</span>
                      </>,
                    )}
                  </li>
                ))}
              </ul>
            </Named>
          )}
        </Part>
      )}
      {before.length + after.length > 0 && (
        <div className="grid grid-cols-1 gap-7 @xl:grid-cols-2 @xl:gap-6">
          {flow("Logic before", "before", before)}
          {flow("Logic after", "after", after)}
        </div>
      )}
      <Part title="Code changes">
        <ol className="flex flex-col gap-6">
          {steps.map((s, i) => (
            <li key={i} className="flex gap-2.5">
              <span className="min-w-3.5 shrink-0 text-quiet tabular-nums">{i + 1}</span>
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div>
                  {row(`step.${i}`, "font-medium", undefined, "h4")}
                  {row(`who.${i}`, "text-sm text-quiet")}
                </div>
                {s.context && <Named name="What to know first">{row(`context.${i}`)}</Named>}
                {row(`details.${i}`)}
                {s.files.map((f, j) => (
                  <div key={f.path} className="flex flex-col gap-1.5">
                    {row(`file.${i}.${j}`, "font-mono text-xs leading-5", <FileName file={f} isThere={s.repo === "" && f.how !== (plan.state === "started" ? "deleted" : "new")} open={open} />)}
                    {f.changes.map((c, k) => (
                      <div key={k} className="flex flex-col gap-1.5">
                        {row(
                          `change.${i}.${j}.${k}`,
                          "",
                          c.part === "" ? undefined : (
                            <>
                              <span className="font-mono text-sm">{c.part}</span> <span className="text-quiet">{coded(c.what)}</span>
                            </>
                          ),
                        )}
                        {row(`code.${i}.${j}.${k}`, CODE, undefined, "div")}
                      </div>
                    ))}
                  </div>
                ))}
                {s.done && <Named name="Done when">{row(`done.${i}`)}</Named>}
              </div>
            </li>
          ))}
        </ol>
      </Part>
      {(tests.length > 0 || command) && (
        <Part title="Test cases">
          <ol className="flex flex-col gap-5">
            {tests.map((t, i) => (
              <li key={i} className="flex gap-2.5">
                <span className="min-w-3.5 shrink-0 text-quiet tabular-nums">{i + 1}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  {row(
                    `test.${i}`,
                    "",
                    <>
                      <span className="font-medium">{t.title}</span> <span className="text-sm text-quiet">{TEST_KINDS[t.kind]}</span>
                    </>,
                  )}
                  <dl className="grid grid-cols-1 gap-x-3 @md:grid-cols-[7.5rem_1fr] [&>dt]:text-quiet [&>dd]:whitespace-pre-wrap [&>dd]:[overflow-wrap:anywhere] @max-md:[&>dd]:mb-1">
                    {t.setup && <><dt>Set up</dt><dd>{coded(t.setup)}</dd></>}
                    {t.action && <><dt>Do</dt><dd>{coded(t.action)}</dd></>}
                    {t.expect && <><dt>Must come out</dt><dd>{coded(t.expect)}</dd></>}
                  </dl>
                  <p className={t.file ? PLACE : "text-sm text-quiet"}>{t.file || "Looked at by hand"}</p>
                </div>
              </li>
            ))}
          </ol>
          {command && <Named name="Run them with">{row("command", CODE, undefined, "div")}</Named>}
        </Part>
      )}
      {risks.length > 0 && <Part title="Risks">{bullets("risk", risks)}</Part>}
      {unknown.length > 0 && <Part title="Still open">{bullets("open", unknown)}</Part>}
    </article>
  );
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <h3 className={HEAD}>{title}</h3>
      {children}
    </section>
  );
}

function Named({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-sm text-quiet">{name}</h4>
      {children}
    </div>
  );
}

/** What stands between backticks is code. */
const coded = (text: string): ReactNode => (text.includes("`") ? text.split(/`([^`\n]+)`/).map((t, i) => (i % 2 === 1 ? <code key={i} className="font-mono text-sm">{t}</code> : t)) : text);
const sentence = (text: string) => `${text.replace(/^[a-z](?=[a-z]* )/, (c) => c.toUpperCase())}${/[.!?…]$/.test(text) ? "" : "."}`;

/** "src/a.ts:12" opens there. */
function Place({ at, open }: { at: string; open: Props["open"] }) {
  const [, path = at, line] = /^(\S*?):(\d+)/.exec(at) ?? [];
  if (line === undefined) return <span className={`block ${PLACE}`}>{at}</span>;
  return (
    <button type="button" title={`Open ${at}`} onClick={() => open(path, Number(line))} className={`block text-left hover:text-ink hover:underline ${PLACE}`}>
      {at}
    </button>
  );
}

/** `isThere`: one that is not there yet, no longer, or in another repo can't be opened. */
function FileName({ file: { path, how }, isThere, open }: { file: PlanFile; isThere: boolean; open: Props["open"] }) {
  return (
    <>
      {isThere ? (
        <button type="button" title={`Open ${path}`} onClick={() => open(path)} className="text-left font-medium [overflow-wrap:anywhere] hover:underline">
          {path}
        </button>
      ) : (
        <span className="font-medium">{path}</span>
      )}
      {how !== "changed" && <span className="text-quiet">, {how}</span>}
    </>
  );
}

function Moved({ client, threadId, itemId, moved: { files, inPlan }, connected, toChat }: { client: WsClient; threadId: string; itemId: string; moved: { files: string[]; inPlan: number }; connected: boolean; toChat: () => void }) {
  const who = useWho();
  const check = useAction();
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, 3);
  return (
    <section aria-label="Changed since" className="flex flex-col items-start gap-2 border-t border-line pt-3.5 text-sm">
      <p className={inPlan > 0 ? "text-ask" : "text-quiet"}>
        {files.length === 1 ? "1 file is" : `${files.length} files are`} different now from when this plan was written{inPlan === 0 ? `; ${files.length === 1 ? "it is not" : "none of them is"} in the plan.` : files.length === 1 ? ", and it is in the plan." : `, ${inPlan === files.length ? "all of them" : inPlan} in the plan.`}
      </p>
      <ul className="font-mono text-xs text-quiet">
        {shown.map((f) => (
          <li key={f} className="[overflow-wrap:anywhere]">
            {f}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!connected || check.phase !== "ready"}
          onClick={() =>
            void check.run(async () => {
              await client.request("plans.check", { threadId, itemId });
              toChat();
            })
          }
        >
          Let {who} check the plan
        </Button>
        {files.length > 3 && (
          <Button look="quiet" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${files.length}`}
          </Button>
        )}
      </div>
      <ErrorText>{check.error}</ErrorText>
    </section>
  );
}

export const FOOT = "flex flex-wrap items-center gap-2 border-t border-line px-5 py-3";

function Decide({ client, data: { thread, runs }, connected, plan, edit, show, toChat }: Props & { plan: PlanVersion; edit: () => void }) {
  const who = useWho();
  const action = useAction({ again: true });
  const off = action.phase !== "ready" || !connected;
  if (plan.state === "started")
    return (
      <footer className={FOOT}>
        <p className="mr-auto text-sm text-quiet">{runs.some((r) => r.status === "queued") ? "Coding starts from this plan as soon as it is its turn." : "Coding started from this plan. Say in the chat what should be different."}</p>
        <Button onClick={() => show({ tab: "changes" })}>See the changes</Button>
      </footer>
    );
  const about = { threadId: thread.id, itemId: plan.itemId };
  return (
    <footer className={FOOT}>
      <Button
        look="main"
        disabled={off}
        onClick={() =>
          void action.run(async () => {
            await client.request("plans.start", about);
            show({ tab: null, plan: null });
            toChat();
          })
        }
      >
        Start coding
      </Button>
      <Button look="quiet" onClick={edit}>
        Edit plan
      </Button>
      {plan.state === "open" ? (
        <Button look="quiet" disabled={off} onClick={() => void action.run(() => client.request("plans.refuse", about))}>
          Say no
        </Button>
      ) : (
        <p className="text-sm text-quiet">You said no to this plan. {who} is told with your next message.</p>
      )}
      <ErrorText>{action.error}</ErrorText>
    </footer>
  );
}

function Older({ client, data: { thread }, connected, plan, newest, show }: Props & { plan: PlanVersion; newest: PlanVersion }) {
  const again = useAction({ again: true });
  const [commandId] = useState(() => crypto.randomUUID());
  return (
    <footer className={FOOT}>
      <p className="mr-auto text-sm text-quiet">This is an older version.</p>
      <Button
        disabled={again.phase !== "ready" || !connected}
        onClick={() =>
          void again.run(async () => {
            await client.request("plans.save", { threadId: thread.id, commandId, itemId: newest.itemId, plan: planOnly(plan), over: true });
            show({ plan: null });
          })
        }
      >
        Use this one again
      </Button>
      <Button look="quiet" onClick={() => show({ plan: null })}>
        Go to the newest
      </Button>
      <ErrorText>{again.error}</ErrorText>
    </footer>
  );
}
