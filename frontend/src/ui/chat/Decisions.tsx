import { useEffect, useRef, useState } from "react";
import type { AgreedRow } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Options } from "./QuestionCard.tsx";
import { useWho } from "../../logic/who.ts";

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
  if (!agreed.data) return <div className="px-5 py-4 text-quiet">{agreed.error ? <ErrorText>{agreed.error}</ErrorText> : "Loading…"}</div>;
  const { rows, leftOut } = agreed.data;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} role="region" aria-label="Decisions">
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-quiet">{rows.length === 0 && leftOut.length === 0 ? `Nothing is decided yet. What you decide, in an answer or in your own words, is listed here, and so is what ${who} decides for this work.` : `What you and ${who} decided so far. ${who} keeps this list, and gets what fits each of your messages. The plan is written from it.`}</p>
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
                      <Button look="quiet" className="-my-1 px-2!" aria-label={`Change: ${r.question}`} onClick={() => setChanging(key)}>
                        Change
                      </Button>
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
      </div>
    </div>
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
