import { useState } from "react";
import Markdown from "react-markdown";
import type { AutoLine, AutoRound } from "../../../../shared/auto.ts";
import { isLive, nowText } from "../../logic/auto.ts";
import { markdownOptions } from "../../logic/markdown.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { useAction, useOnce } from "../hooks.ts";
import { Icon, type IconName } from "../icons.tsx";

/** What came out of a step, and at the end where to go on. */
export function AutoRow({ text, line, openPull, openChanges }: { text: string; line: AutoLine; openPull: () => void; openChanges: () => void }) {
  if (!line.end)
    return (
      <p className="flex flex-col gap-x-4 sm:flex-row sm:items-baseline">
        <span className={`w-20 shrink-0 text-sm ${line.bad ? "text-bad" : "text-quiet"}`}>{(line.who as string) === "Team lead" /* before 23 Dec */ ? "Team" : line.who}</span>
        <span className="min-w-0 text-base [overflow-wrap:anywhere]">{text}</span>
      </p>
    );
  const { pull, changed } = line.end;
  return (
    <section aria-label="How it ended" className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
      <p className="text-base [overflow-wrap:anywhere]">{text}</p>
      {(pull !== null || changed) && (
        <div className="flex flex-wrap gap-2">
          {pull !== null && (
            <Button look="main" onClick={openPull}>
              Review and merge
            </Button>
          )}
          {changed && <Button onClick={openChanges}>Look at the changes</Button>}
        </div>
      )}
    </section>
  );
}

/** It wants to open the pull request, or can't go on by itself. The same decision is in the Inbox. */
export function AutoAsk({ client, ask, connected }: { client: WsClient; ask: NonNullable<AutoRound["ask"]>; connected: boolean }) {
  const who = useWho();
  const [text, setText] = useState("");
  const answer = useOnce();
  const say = (given: { choice: "yes" | "no"; text?: string }) => answer.run((commandId) => client.request("decision.answer", { commandId, id: ask.decisionId, answer: given }));
  const off = answer.busy || !connected;
  return (
    <section aria-label={ask.title} className="flex flex-col gap-3 rounded-lg border border-ask/60 bg-card p-4">
      <h2 className="text-base font-medium [overflow-wrap:anywhere]">{ask.title}</h2>
      <p className="text-quiet [overflow-wrap:anywhere]">{ask.text}</p>
      {ask.pull && (
        <div className="flex max-h-72 flex-col gap-2 overflow-y-auto rounded-lg border border-line bg-page px-4 py-3">
          <p className="font-medium [overflow-wrap:anywhere]">{ask.pull.title}</p>
          <div className="prose-chat">
            <Markdown {...markdownOptions}>{ask.pull.text}</Markdown>
          </div>
        </div>
      )}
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
      <div className="flex flex-wrap gap-2">
        {text.trim() !== "" ? (
          <Button look="main" disabled={off} onClick={() => say({ choice: "no", text })}>
            Send it to {who}
          </Button>
        ) : (
          <>
            <Button look="main" disabled={off} onClick={() => say({ choice: "yes" })}>
              {ask.yes}
            </Button>
            <Button look="quiet" disabled={off} onClick={() => say({ choice: "no" })}>
              {ask.no}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

export function PauseButton({ client, threadId, round, connected }: { client: WsClient; threadId: string; round: AutoRound; connected: boolean }) {
  const who = useWho();
  const act = useAction({ again: true });
  const paused = round.state === "paused";
  return (
    <>
      <HaltError>{act.error}</HaltError>
      <HaltButton icon={paused ? "play" : "pause"} label={paused ? "Continue" : "Pause"} title={paused ? "Continue where it was held" : `Pause. ${who} stops what it does now, nothing is lost`} tone={paused ? "main" : "plain"} disabled={act.phase !== "ready" || !connected} onClick={() => void act.run(() => client.request(paused ? "auto.goOn" : "auto.pause", { threadId }))} />
    </>
  );
}

const HALT = { main: "bg-main text-on-main enabled:hover:brightness-110", bad: "bg-bad text-on-bad enabled:hover:brightness-110", plain: "border border-edge enabled:hover:bg-hover" };
/** Round, as the one that sends, and beside it. */
export const HaltButton = ({ icon, label, title, tone, disabled, onClick }: { icon: IconName; label: string; title: string; tone: keyof typeof HALT; disabled: boolean; onClick: () => void }) => (
  <button type="button" aria-label={label} title={title} disabled={disabled} onClick={onClick} className={`ml-1 flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:size-10 ${HALT[tone]}`}>
    <Icon name={icon} />
  </button>
);
/** Beside the buttons there is no room for words, so they stand at the edge of what the buttons are in. */
export const HaltError = ({ children }: { children: string | null }) =>
  children && (
    <div className="absolute right-2 bottom-full z-10 mb-1.5 max-w-80 rounded-md border border-line bg-float px-3 py-2 shadow-float in-[header]:top-full in-[header]:bottom-auto">
      <ErrorText>{children}</ErrorText>
    </div>
  );

/** Where only the chat fits: how far it is, above the message box. */
export function AutoBar({ round, open }: { round: AutoRound; open: () => void }) {
  if (!isLive(round)) return null;
  return (
    <div className="mx-auto w-full max-w-[760px] px-5 pb-2">
      <button type="button" onClick={open} title="Show the steps" className="flex min-h-8 w-full items-center gap-2.5 rounded-md border border-line px-3 text-left text-sm hover:bg-hover">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${round.state === "running" ? "animate-pulse bg-good motion-reduce:animate-none" : round.state === "asking" ? "bg-ask" : "bg-edge"}`} />
        <span className="min-w-0 flex-1 truncate">{nowText(round)}</span>
        <span className="text-quiet">Steps</span>
        <Icon name="right" size={13} className="text-quiet" />
      </button>
    </div>
  );
}
