import { useId, useState } from "react";
import type { DoFact, DoState, DoStep, DoView } from "../../../../shared/protocol.ts";
import { doTitle, endText, STEP, yesText } from "../../logic/doing.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, Link, TextField } from "../bits.tsx";
import { useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";

/** Long ones scroll and say how many there are; nothing is left out. */
const BOX = "max-h-72 overflow-y-auto";

function Fact({ label, text, list, exact }: DoFact) {
  if (exact)
    return (
      <div className="sm:col-span-2">
        <dt className="mb-1 text-sm text-quiet">{label}</dt>
        <dd>
          <Exact>{visible(text)}</Exact>
        </dd>
      </div>
    );
  return (
    <div className="flex flex-col gap-x-4 sm:col-span-2 sm:grid sm:grid-cols-subgrid">
      <dt className="text-sm text-quiet sm:pt-px">{visible(label)}</dt>
      <dd className="min-w-0">
        {list ? (
          <ul tabIndex={list.length > 12 ? 0 : undefined} aria-label={label} className={BOX}>
            {list.map((line, i) => (
              <li key={i} className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                {visible(line)}
              </li>
            ))}
          </ul>
        ) : (
          <p tabIndex={text.length > 1200 ? 0 : undefined} className={`${BOX} [overflow-wrap:anywhere] whitespace-pre-wrap`}>
            {visible(text)}
          </p>
        )}
      </dd>
    </div>
  );
}

function Mark({ state, n }: { state: DoStep["state"]; n: number }) {
  if (state === "done") return <Icon name="check" size={15} className="text-good" />;
  if (state === "failed") return <Icon name="close" size={15} className="text-bad" />;
  if (state === "now") return <span className="size-2 animate-pulse rounded-full bg-good motion-reduce:animate-none" />;
  return <span className="text-sm text-quiet tabular-nums">{n}</span>;
}

/** What will happen, word for word. Once it is answered: how far it came. */
export function DoSteps({ steps, state }: { steps: readonly DoStep[]; state: DoState }) {
  const asked = state === "asked";
  const one = steps.length === 1;
  // Its words are the title already, and nothing came of it.
  if (one && (state === "refused" || state === "gone")) return null;
  return (
    <ol className="flex flex-col gap-4">
      {steps.map((s, i) => (
        <li key={i} className={one && asked ? "" : "flex gap-2.5"}>
          {!(one && asked) && (
            <span aria-hidden className="flex h-6 w-4 shrink-0 items-center justify-center">
              <Mark state={s.state} n={i + 1} />
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {!one && (
              <p className={`[overflow-wrap:anywhere] ${asked ? "font-medium" : s.state === "skipped" ? "text-quiet" : ""}`}>
                {!asked && <span className="sr-only">{STEP[s.state]}: </span>}
                {visible(s.words)}
              </p>
            )}
            {asked && s.facts.length > 0 && (
              <dl className="flex flex-col gap-x-4 gap-y-2 sm:grid sm:grid-cols-[minmax(5rem,max-content)_minmax(0,1fr)]">
                {s.facts.map((f, k) => (
                  <Fact key={k} {...f} />
                ))}
              </dl>
            )}
            {asked && s.careful.map((c) => (
              <p key={c} className="text-ask [overflow-wrap:anywhere]">
                {visible(c)}
              </p>
            ))}
            {!asked && s.said && <p className={`${BOX} text-sm [overflow-wrap:anywhere] whitespace-pre-wrap ${s.state === "failed" ? "text-bad" : "text-quiet"}`}>{visible(s.said)}</p>}
            {!asked && s.href && (
              <Link href={s.href} className="w-fit text-sm text-accent underline underline-offset-2">
                Open it
              </Link>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Claude asks the app to do something: the user reads what will really run, and presses. After that the same place says how it went. */
export function DoCard({ client, view, here, connected }: { client: WsClient; view: DoView; here: boolean; connected: boolean }) {
  const title = useId();
  const [text, setText] = useState("");
  const answer = useOnce();
  const { state, steps, why, decisionId } = view;
  // Small things that were done at once: a line, no card.
  if (decisionId === null)
    return (
      <>
        {steps.map((s, i) => (
          <p key={i} className={`text-sm [overflow-wrap:anywhere] ${s.state === "failed" ? "text-bad" : "text-quiet"}`}>
            {visible(s.said ?? s.words)}
            {s.href && (
              <>
                {" "}
                <Link href={s.href} className="text-accent underline underline-offset-2">
                  Open it
                </Link>
              </>
            )}
          </p>
        ))}
      </>
    );
  const asks = state === "asked" && here;
  const say = (given: { choice: "yes" | "no"; text?: string }) => answer.run((commandId) => client.request("decision.answer", { commandId, id: decisionId, answer: given }));
  const off = answer.busy || !connected;
  const end = endText(view);
  return (
    <section role="group" aria-labelledby={title} className={`flex flex-col gap-3.5 rounded-lg border bg-card p-4 ${asks ? "border-ask/60" : "border-line"}`}>
      <h2 id={title} className="text-base font-medium [overflow-wrap:anywhere]">
        {visible(doTitle(view))}
      </h2>
      <DoSteps steps={steps} state={state} />
      {state === "asked" && why && <p className="border-l-2 border-line pl-3 text-sm text-quiet [overflow-wrap:anywhere]">Claude says: {visible(why)}</p>}
      {end && <p className="text-sm text-quiet [overflow-wrap:anywhere]">{end}</p>}
      {state === "asked" && !here && <p className="text-sm text-quiet">This was asked in the chat this one goes on from. Answer it there.</p>}
      {asks && (
        <>
          <TextField
            aria-label="What should be different"
            value={text}
            placeholder="Or write what should be different"
            onChange={(e) => {
              answer.fresh();
              setText(e.target.value);
            }}
          />
          <ErrorText>{answer.error}</ErrorText>
          <div className="flex flex-wrap items-center gap-2">
            {text.trim() !== "" ? (
              <Button look="main" disabled={off} onClick={() => say({ choice: "no", text })}>
                Send it to Claude
              </Button>
            ) : (
              <>
                <Button look="main" disabled={off} onClick={() => say({ choice: "yes" })}>
                  {yesText(steps)}
                </Button>
                <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
                  No
                </Button>
              </>
            )}
            {!connected && <span className="text-sm text-quiet">You can answer when the connection is back.</span>}
          </div>
        </>
      )}
      {state === "running" && here && (
        <>
          <ErrorText>{answer.error}</ErrorText>
          <div>
            <Button disabled={off} onClick={() => answer.run(() => client.request("doing.stop", { threadId: view.threadId, id: view.id }))}>
              Stop
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
