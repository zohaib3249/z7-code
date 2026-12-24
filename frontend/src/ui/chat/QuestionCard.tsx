import { useId, useRef } from "react";
import type { Item, Question, QuestionPayload } from "../../../../shared/protocol.ts";
import { YOU_DECIDE } from "../../../../shared/modes.ts";
import { pick, usePicks } from "../../logic/picks.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { useKept } from "../inbox/kept.ts";

/** The answers to one question, to pick from. */
export function Options({ question, picked, onPick }: { question: Pick<Question, "options" | "multiple">; picked: readonly string[]; onPick: (label: string) => void; }) {
  if (question.options.length === 0) return null;
  return (
    <div className="divide-y divide-line overflow-hidden rounded-lg border border-edge bg-card">
      {question.options.map((o) => {
        const on = picked.includes(o.label);
        return (
          <button key={o.label} type="button" aria-pressed={on} onClick={() => onPick(o.label)} className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left focus-visible:-outline-offset-2 ${on ? "bg-picked" : "hover:bg-hover"}`}>
            <span aria-hidden className={`mt-[3px] flex size-4 shrink-0 items-center justify-center border ${question.multiple ? "rounded-sm" : "rounded-full"} ${on ? "border-main bg-main text-on-main" : "border-quiet/75"}`}>{on && (question.multiple ? <Icon name="check" size={12} /> : <span className="size-1.5 rounded-full bg-on-main" />)}</span>
            <span className="flex min-w-0 flex-col">
              <span className="font-medium [overflow-wrap:anywhere]">{o.label}</span>
              {o.note && <span className="text-sm text-quiet [overflow-wrap:anywhere]">{o.note}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Something only the user knows. Own words go in its field; the message box below answers Claude's questions too. */
export function QuestionCard({ client, item, connected }: { client: WsClient; item: Item<QuestionPayload>; connected: boolean }) {
  const who = useWho();
  const { questions, helper, decisionId, answers, text } = item.payload;
  const title = useId();
  const picked = usePicks(item.id);
  // The same words as in the Inbox.
  const [own, setOwn, forget] = useKept(`decision:${decisionId}`, "");
  const answer = useAction({ again: true });
  const sent = useRef({ key: "", commandId: "" });
  // Stopped, or no longer needed: what was asked stays to read.
  if (answers === null && item.status === "cancelled") {
    return (
      <section aria-label="Question without an answer" className="flex flex-col gap-1 border-l-2 border-line pl-3.5 [overflow-wrap:anywhere]">
        {questions.map((q) => (
          <p key={q.id} className="whitespace-pre-wrap">{q.question}</p>
        ))}
        <p className="text-sm text-quiet">Not answered.</p>
      </section>
    );
  }
  if (answers !== null) {
    return (
      <section aria-label="Answered question" className="flex flex-col gap-2 border-l-2 border-line pl-3.5">
        {questions.map((q) => (
          <div key={q.id} className="[overflow-wrap:anywhere]">
            <p className="text-sm text-quiet">{q.question}</p>
            <p className="whitespace-pre-wrap">{(answers[q.id] ?? []).join(", ") || text}</p>
          </div>
        ))}
        {text && questions.every((q) => (answers[q.id] ?? []).length > 0) && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>}
      </section>
    );
  }
  const send = (words: string) =>
    void answer.run(async () => {
      const given = { answers: picked, ...(words.trim() === "" ? {} : { text: words }) };
      const key = JSON.stringify(given);
      if (sent.current.key !== key) sent.current = { key, commandId: crypto.randomUUID() };
      await client.request("decision.answer", { commandId: sent.current.commandId, id: decisionId, answer: given });
      forget();
    });
  const open = questions.filter((q) => (picked[q.id] ?? []).length === 0).length;
  const off = answer.phase !== "ready" || !connected;
  return (
    <section role="group" aria-labelledby={title} className={`flex flex-col gap-2.5 ${helper ? "rounded-lg border border-ask/60 bg-card p-4" : ""}`}>
      <p id={title} className={helper ? "text-sm text-quiet" : "sr-only"}>
        {helper ? `The helper ${helper} asks` : `${who} asks`}
      </p>
      {questions.map((q) => (
        <div key={q.id} role="group" aria-label={q.question} className="flex flex-col gap-2.5 not-first:mt-2">
          <h2 className="text-base font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">{q.question}</h2>
          {q.multiple && <p className="text-sm text-quiet">You can pick more than one.</p>}
          <Options question={q} picked={picked[q.id] ?? []} onPick={(label) => pick(item.id, q.id, label, q.multiple)} />
        </div>
      ))}
      <textarea
        aria-label="Your own answer"
        rows={open > 0 && questions.every((q) => q.options.length === 0) ? 2 : 1}
        value={own}
        placeholder={questions.some((q) => q.options.length > 0) ? "Or write your own answer" : "Write your answer"}
        onChange={(e) => setOwn(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || own.trim() === "" || off) return;
          e.preventDefault();
          send(own);
        }}
        className="field field-sizing-content max-h-40 resize-none"
      />
      <ErrorText>{answer.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-2">
        <Button look="main" disabled={off || (open > 0 && own.trim() === "")} onClick={() => send(own)}>
          Answer
        </Button>
        {!helper && (
          <Button look="quiet" disabled={off} title={open < questions.length && open > 0 ? `${who} decides what you did not pick` : `${who} picks what fits best and says why`} onClick={() => send(YOU_DECIDE)}>
            {YOU_DECIDE}
          </Button>
        )}
        {!connected && <span className="text-sm text-quiet">You can answer when the connection is back.</span>}
      </div>
    </section>
  );
}
