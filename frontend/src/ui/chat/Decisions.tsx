import { useEffect, useRef, useState } from "react";
import type { AgreedRow, MethodResult } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Bones, Button, ErrorText, Link } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Options } from "./QuestionCard.tsx";
import { EVERY_REPO, fromDecision, type MemoryPlace } from "../../logic/memory.ts";
import { HREF } from "../../logic/route.ts";
import { useWho } from "../../logic/who.ts";
import { FactDialog, Facts } from "../memory/Facts.tsx";

const NOTED = new Set(["mcp__user__agree", "mcp__user__leave_out"]);
/** Changes when something that is shown here did. */
export const settledStamp = ({ items }: ThreadData) =>
  items
    .filter((i) => i.type === "user_input_request" || NOTED.has((i.payload as { tool?: string } | null)?.tool ?? ""))
    .map((i) => i.id + i.updatedAt)
    .join();

/** What the user and Claude settled. */
export function Decisions({ client, data, connected }: { client: WsClient; data: ThreadData; connected: boolean }) {
  const who = useWho();
  const { thread } = data;
  const agreed = useAnswer(client, "agreed.get", { threadId: thread.id }, []);
  const now = settledStamp(data);
  const { refresh } = agreed;
  useEffect(refresh, [now, refresh]);
  const [changing, setChanging] = useState<string | null>(null);
  const memory = useAnswer(client, "memory.ofChat", { threadId: thread.id }, ["memory"]);
  const [keeping, setKeeping] = useState<{ topic: string; text: string } | null>(null);
  if (!agreed.data) return <div className="px-5 py-4 text-quiet">{agreed.error ? <ErrorText>{agreed.error}</ErrorText> : <Bones />}</div>;
  const { rows, leftOut } = agreed.data;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} role="region" aria-label="Memory">
      <div className="flex flex-col gap-3 px-5 py-4">
        <h3 className="font-medium">Decisions</h3>
        <p className="-mt-2 text-quiet">{rows.length === 0 && leftOut.length === 0 ? `Nothing is decided yet. What you decide, in an answer or in your own words, is listed here, and so is what ${who} decides for this work.` : `What you and ${who} decided so far. ${who} keeps this list, and gets what fits each of your messages. The plan is written from it.`}</p>
        <dl className={rows.length > 0 ? "rows" : ""}>
          {rows.map((r) => {
            const key = `${r.itemId}:${r.questionId}`;
            return (
              <div key={key} className="flex flex-col gap-0.5 py-2.5">
                <dt className="text-sm text-quiet [overflow-wrap:anywhere]">{r.question}</dt>
                {changing === key ? (
                  <dd>
                    <Change client={client} threadId={thread.id} row={r} connected={connected} onDone={() => setChanging(null)} />
                  </dd>
                ) : (
                  <dd className="flex items-start gap-3">
                    <span className={`min-w-0 flex-1 pt-0.5 [overflow-wrap:anywhere] ${r.answer === null ? "text-ask" : ""}`}>{r.answer === null ? "Waiting for your answer" : r.left ? `${who} decides` : r.answer}</span>
                    {r.answer !== null && thread.archivedAt === null && (
                      <span className="-my-1 -mr-2 flex shrink-0">
                        <Button look="quiet" className="px-2!" aria-label={`Change: ${r.question}`} onClick={() => setChanging(key)}>
                          Change
                        </Button>
                        {!r.left && (
                          <Button look="quiet" className="px-2!" aria-label={`Keep for later chats: ${r.question}`} title="Later chats know it too" onClick={() => setKeeping(fromDecision(r.question, r.answer!))}>
                            Keep
                          </Button>
                        )}
                      </span>
                    )}
                  </dd>
                )}
                {changing !== key && r.answer !== null && !r.left && r.by !== null && (
                  <dd className="text-xs text-quiet [overflow-wrap:anywhere]">
                    {r.by === "user" ? "You decided" : `${who} decided`}
                    {r.why !== null && `: ${r.why}`}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
        {leftOut.length > 0 && <p className="text-quiet [overflow-wrap:anywhere]">Not part of this: {leftOut.join(", ")}</p>}
        <ErrorText>{agreed.error}</ErrorText>
        <Remembered client={client} threadId={thread.id} off={thread.archivedAt !== null} got={memory} />
        {keeping && memory.data && <FactDialog client={client} draft={{ id: null, ...keeping, priority: "important", ...(({ level, owner }) => ({ level, owner }))(placesOf(memory.data, thread.id)[1]!) }} places={placesOf(memory.data, thread.id).slice(1)} onClose={() => setKeeping(null)} />}
      </div>
    </div>
  );
}

type OfChat = MethodResult<"memory.ofChat">;
const placesOf = ({ repo }: OfChat, threadId: string): MemoryPlace[] => [{ level: "chat", owner: threadId, title: "Only this chat" }, ...(repo ? [{ level: "repo" as const, owner: repo.projectId, title: repo.title }] : []), EVERY_REPO];

/** Beside the decisions: what this chat keeps for itself, what it saved for later ones, and the way to the rest. */
function Remembered({ client, threadId, off, got: { data, error } }: { client: WsClient; threadId: string; off: boolean; got: { data: OfChat | null; error: string | null } }) {
  const who = useWho();
  const [adding, setAdding] = useState(false);
  if (!data) return <ErrorText>{error}</ErrorText>;
  const places = placesOf(data, threadId);
  const settings = `${HREF.settings}/memory`;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 border-t border-line pt-4">
        <h3 className="min-w-0 flex-1 font-medium">Remembered in this chat</h3>
        {!off && (
          <Button look="quiet" className="-mr-2 px-2!" onClick={() => setAdding(true)}>
            Add
          </Button>
        )}
      </div>
      {data.chat.length === 0 && <p className="-mt-2 text-quiet">Nothing yet. {who} keeps here what it finds out for this work, so it still knows it when a long chat is made shorter.</p>}
      <Facts client={client} facts={data.chat} places={places} inChat={threadId} off={off} />
      {data.saved.length > 0 && <h3 className="mt-2 border-t border-line pt-4 font-medium">Saved from here for later chats</h3>}
      <Facts client={client} facts={data.saved} places={places.slice(1)} inChat={threadId} off={off} />
      <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-4 text-sm text-quiet">
        {data.repo && (
          <Link href={`${settings}/${encodeURIComponent(data.repo.projectId)}`} className="underline underline-offset-2 hover:text-ink">
            All of {data.repo.title}: {data.repo.count}
          </Link>
        )}
        <Link href={`${settings}/app`} className="underline underline-offset-2 hover:text-ink">
          For every repo: {data.app}
        </Link>
      </p>
      {adding && <FactDialog client={client} draft={{ id: null, topic: "", text: "", priority: "important", level: "chat", owner: threadId }} places={places} onClose={() => setAdding(false)} />}
    </>
  );
}

/** Under the last answer of a brainstorm: on to the plan. */
export function WritePlan({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const plan = useAction();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button look="main" disabled={plan.phase !== "ready" || !connected} onClick={() => void plan.run(() => client.request("agreed.plan", { threadId }))}>
        Write the plan
      </Button>
      <ErrorText>{plan.error}</ErrorText>
    </div>
  );
}

function Change({ client, threadId, row, connected, onDone }: { client: WsClient; threadId: string; row: AgreedRow; connected: boolean; onDone: () => void }) {
  const who = useWho();
  const [picked, setPicked] = useState<string[]>(() => row.options.map((o) => o.label).filter((l) => (row.multiple ? (row.answer ?? "").split(", ").includes(l) : l === row.answer)));
  const [own, setOwn] = useState(row.options.length === 0 ? (row.answer ?? "") : "");
  const save = useAction({ again: true });
  const sent = useRef({ answer: "", commandId: "" });
  const answer = own.trim() || picked.join(", ");
  const go = () =>
    void save.run(async () => {
      if (sent.current.answer !== answer) sent.current = { answer, commandId: crypto.randomUUID() };
      await client.request("agreed.change", { threadId, commandId: sent.current.commandId, itemId: row.itemId, questionId: row.questionId, answer });
      onDone();
    });
  return (
    <div className="flex flex-col gap-2 pt-1.5" onKeyDown={(e) => e.key === "Escape" && onDone()}>
      <Options
        question={row}
        picked={picked}
        onPick={(l) => {
          setOwn("");
          setPicked((all) => (row.multiple ? (all.includes(l) ? all.filter((x) => x !== l) : [...all, l]) : [l]));
        }}
      />
      <textarea aria-label="Your answer" autoFocus rows={1} value={own} placeholder={row.options.length > 0 ? "Or in your own words" : ""} onChange={(e) => setOwn(e.target.value)} className="field field-sizing-content max-h-40 resize-none" />
      <ErrorText>{save.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-2">
        <Button look="main" disabled={answer === "" || answer === row.answer || save.phase !== "ready" || !connected} onClick={go}>
          Change
        </Button>
        <Button look="quiet" onClick={onDone}>
          Cancel
        </Button>
        <span className="text-xs text-quiet">{who} gets it as a message.</span>
      </div>
    </div>
  );
}
