import { useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import { pullState } from "../../../../shared/states.ts";
import type { MergeStyle, Pull, PullCheck, PullTalk, PullTask } from "../../../../shared/team.ts";
import { markdownOptions } from "../../logic/markdown.ts";
import { answered, checksTitle, inOrder, inTheWay, many, readable, STYLE, talks, tookText } from "../../logic/pull.ts";
import { age } from "../../logic/sidebar.ts";
import { visible } from "../../logic/tools.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Pill, type PillTone, Tile } from "../bits.tsx";
import { useNow, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Outside, replyKey, ReplyText, useSay } from "../inbox/DecisionView.tsx";
import { useKept } from "../inbox/kept.ts";
import { Select } from "../Select.tsx";

/** The same for every part of the page. */
export interface Part {
  client: WsClient;
  threadId: string;
  /** "" = the chat's own, else the folder of one inside it. */
  repo: string;
  /** Another one than the chat's own. */
  number?: number;
  connected: boolean;
  refresh: () => void;
  toChat: () => void;
}

export const State = ({ pull }: { pull: Parameters<typeof pullState>[0] }) => {
  const { tone, words } = pullState(pull);
  return <Pill tone={tone satisfies PillTone}>{words}</Pill>;
};

export const Line = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-card px-3 py-2.5">{children}</div>;
export const LINE_TEXT = "min-w-[12rem] flex-1 text-sm [overflow-wrap:anywhere]";

/** A button that sends Claude to work in the chat. */
export function AskClaude({ client, threadId, repo, connected, toChat, refresh, task, disabled, children }: Part & { task: PullTask; disabled?: boolean; children: ReactNode }) {
  const ask = useOnce();
  return (
    <>
      <Button
        disabled={ask.busy || !connected || disabled}
        onClick={() =>
          ask.run(async (commandId) => {
            await client.request("pull.fix", { threadId, repo, task, commandId });
            refresh();
            toChat();
          })
        }
      >
        {ask.busy ? "Asking…" : children}
      </Button>
      <ErrorText>{ask.error}</ErrorText>
    </>
  );
}

/** Marks it as ready, or merges it the way the user picks. `notes` = what they should know first. */
export function MergeBar({ client, threadId, repo, number, connected, refresh, pull, notes, off }: Part & { pull: Pull; notes: readonly string[]; off: boolean }) {
  const merge = useOnce();
  const ready = useOnce();
  const [picked, setPicked] = useState<MergeStyle | null>(null);
  const [asking, setAsking] = useState(false);
  const style = picked !== null && pull.styles.includes(picked) ? picked : pull.styles[0];
  const stop = inTheWay(pull);
  const go = () => {
    setAsking(false);
    merge.run(async (commandId) => {
      await client.request("pull.merge", { threadId, repo, number, style: style!, headSha: pull.headSha, commandId });
      refresh();
    });
  };
  // Other commits, or another way: that is another click.
  const { fresh } = merge;
  useEffect(fresh, [pull.headSha, style, fresh]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {pull.draft ? (
          <Button
            look="main"
            disabled={ready.busy || !connected}
            onClick={() =>
              ready.run(async () => {
                await client.request("pull.ready", { threadId, repo, number });
                refresh();
              })
            }
          >
            {ready.busy ? "Marking…" : "Mark as ready"}
          </Button>
        ) : (
          <Button look="main" disabled={merge.busy || !connected || stop !== null || off} onClick={() => (notes.length > 0 ? setAsking(true) : go())}>
            {merge.busy ? "Merging…" : `Merge into ${pull.base}`}
          </Button>
        )}
        {!pull.draft && pull.styles.length > 1 && (
          <Select aria-label="How to merge" className="text-sm" value={style} disabled={merge.busy} onPick={setPicked} options={pull.styles.map((s) => ({ value: s, label: STYLE[s] }))} />
        )}
        {!pull.draft && pull.styles.length === 1 && <span className="text-sm text-quiet">{STYLE[pull.styles[0]!]}. The repo allows only this.</span>}
      </div>
      <ErrorText>{merge.error ?? ready.error}</ErrorText>
      {stop && !stop.task && !merge.busy && <p className="text-sm text-quiet">{stop.text}</p>}
      {asking && (
        <Dialog title={number === undefined ? `Merge into ${pull.base} all the same?` : `Merge into ${pull.base}?`} onClose={() => setAsking(false)}>
          <ul className="flex flex-col gap-1.5 px-4 pt-4">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2 p-4">
            <Button look="quiet" onClick={() => setAsking(false)}>
              Go back
            </Button>
            <Button look="main" onClick={go}>
              Merge
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const CHECK: Record<PullCheck["state"], { icon: "check" | "close" | "refresh" | "more"; look: string; words: string }> = {
  ok: { icon: "check", look: "text-good", words: "Passed" },
  failed: { icon: "close", look: "text-bad", words: "Failed" },
  running: { icon: "refresh", look: "text-quiet", words: "Running" },
  skipped: { icon: "more", look: "text-quiet", words: "Skipped" },
};

export function Checks({ pull, working, ...part }: Part & { pull: Pull; working: boolean }) {
  const who = useWho();
  const { client, threadId, repo, number, connected, refresh } = part;
  const again = useOnce();
  const checks = inOrder(pull.checkList);
  const count = (state: PullCheck["state"]) => checks.filter((c) => c.state === state).length;
  const can = (number === undefined || pull.mayMerge) && checks.some((c) => c.runId !== null) && !checks.some((c) => c.state === "running");
  return (
    <section aria-label={checksTitle(checks)}>
      <div className="flex min-h-8 items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-medium">{checksTitle(checks)}</h2>
          {checks.length > 0 && <Pill tone={count("failed") > 0 ? "bad" : count("running") > 0 ? "busy" : "good"}>{count("failed") > 0 ? `${count("failed")} failed` : count("running") > 0 ? `${count("running")} running` : "All passed"}</Pill>}
        </div>
        {can && (
          <Button
            look="quiet"
            disabled={again.busy || !connected}
            onClick={() =>
              again.run(async (commandId) => {
                await client.request("pull.rerun", { threadId, repo, number, commandId });
                refresh();
              })
            }
          >
            {again.busy ? "Starting…" : "Run again"}
          </Button>
        )}
      </div>
      <ErrorText>{again.error}</ErrorText>
      {checks.length === 0 && <p className="rows mt-1.5 px-4 py-3 text-sm text-quiet">No checks run for this pull request.</p>}
      <ul className={checks.length > 0 ? "rows mt-1.5" : ""}>
        {checks.map((c, i) => {
          const { icon, look, words } = CHECK[c.state];
          return (
            <li key={`${c.name} ${i}`} className="flex min-h-10 items-center gap-3 py-1.5">
              <span className={look} title={words}>
                <Icon name={icon} size={15} />
                <span className="sr-only">{words}</span>
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {visible(c.name)}
                {c.required && c.state !== "ok" && <span className="text-sm text-quiet"> (needed)</span>}
              </span>
              {c.state === "failed" && c.url && (
                <span className="text-sm">
                  <Outside url={c.url}>See why</Outside>
                </span>
              )}
              <span className="text-sm text-quiet">{c.state === "running" ? "Running" : c.state === "skipped" ? "Skipped" : tookText(c.took)}</span>
            </li>
          );
        })}
      </ul>
      {number === undefined && checks.some((c) => c.state === "failed") && (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <AskClaude {...part} task="checks" disabled={working}>
            Let {who} fix it
          </AskClaude>
        </div>
      )}
    </section>
  );
}

const SHOWN_TALKS = 20;

export function Comments({ pull, comments, ...part }: Part & { pull: Pull; comments: readonly PullTalk[] }) {
  const { client, threadId, repo, number, connected, refresh } = part;
  const [all, setAll] = useState(false);
  const [text, setText, forget] = useKept(`pull:${threadId}${repo && `:${repo}`}${number === undefined ? "" : `#${number}`}:comment`, "");
  const send = useOnce();
  const list = talks(comments);
  const older = all ? 0 : Math.max(0, list.length - SHOWN_TALKS);
  return (
    <section aria-label="Comments" className="flex flex-col gap-2.5">
      <h2 className="text-base font-medium">Comments</h2>
      {list.length === 0 && <p className="rows px-4 py-3 text-sm text-quiet">No comments yet.</p>}
      {older > 0 && (
        <Button look="quiet" className="self-start" onClick={() => setAll(true)}>
          Show {many(older, "older one")}
        </Button>
      )}
      {list.length > 0 && (
        <div className="rows">
          {list.slice(older).map((talk) => (
            <Talk key={talk[0]!.id} {...part} talk={talk} open={pull.state === "open"} answered={answered(talk, comments)} />
          ))}
        </div>
      )}
      {pull.state === "open" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (send.busy || !connected || text.trim() === "") return;
            send.run(async (commandId) => {
              await client.request("pull.reply", { threadId, repo, number, to: null, text, commandId });
              forget();
              setText("");
              refresh();
            });
          }}
        >
          <textarea
            aria-label="Write a comment"
            placeholder="Write a comment"
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              send.fresh();
            }}
            className="field field-sizing-content max-h-60 resize-none"
          />
          <ErrorText>{send.error}</ErrorText>
          {text.trim() !== "" && (
            <Button type="submit" look="main" className="self-start" disabled={send.busy || !connected}>
              {send.busy ? "Sending…" : "Send"}
            </Button>
          )}
        </form>
      )}
    </section>
  );
}

const VERDICT = { approved: "Approved", changes: "Asked for changes" } as const;

function Talk({ talk, open, answered, ...part }: Part & { talk: PullTalk[]; open: boolean; answered: boolean }) {
  const now = useNow();
  const first = talk[0]!;
  const last = talk.at(-1)!;
  return (
    <article className="flex flex-col gap-3 py-3">
      {first.path && (
        <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">
          {visible(first.path)}
          {first.line !== null && `, line ${first.line}`}
        </p>
      )}
      {talk.map((c) => (
        <div key={c.id} className="flex flex-col gap-1">
          <p className="flex flex-wrap items-center gap-x-2 font-medium">
            <Tile name={c.author} round />
            {c.mine ? "You" : visible(c.author)}
            {c.verdict && c.verdict !== "comment" && <Pill tone={c.verdict === "approved" ? "good" : "ask"}>{VERDICT[c.verdict]}</Pill>}
            <span className="text-sm font-normal text-quiet">{age(c.at, now)}</span>
          </p>
          {readable(c.text) !== "" && (
            <div className="prose-chat text-base">
              <Markdown {...markdownOptions}>{visible(readable(c.text))}</Markdown>
            </div>
          )}
        </div>
      ))}
      {open && !last.mine && !(last.verdict === "approved" && last.text === "") && <Answer key={last.id} {...part} c={last} answered={answered} />}
    </article>
  );
}

/** Let Claude answer, or do it by hand. */
function Answer({ c, answered, client, threadId, repo, number, connected, refresh, toChat }: Part & { c: PullTalk; /** The user wrote something after it. */ answered: boolean }) {
  const who = useWho();
  const claude = useOnce();
  const change = useOnce();
  const send = useOnce();
  const [writing, setWriting, close] = useKept(`pull:${c.id}:open`, false);
  const [text, setText, forget] = useKept(`pull:${c.id}:text`, "");
  if (c.reply) return <Draft key={c.reply.id} client={client} d={c.reply} refresh={refresh} />;
  const { work } = c;
  const ask = () => claude.run((commandId) => client.request("pull.answer", { threadId, repo, comment: c.id, commandId }).then(refresh));
  const toWork = () =>
    change.run(async (commandId) => {
      await client.request("pull.change", { threadId, repo, comment: c.id, commandId });
      refresh();
      toChat();
    });
  return (
    <div className="flex flex-col gap-2">
      {work?.state === "failed" && <ErrorText>{work.text}</ErrorText>}
      {work?.state === "change" && (
        <Line>
          <p className={LINE_TEXT}>Claude thinks the code has to change: {visible(work.text)}</p>
          <Button disabled={change.busy || !connected} onClick={toWork}>
            {change.busy ? "Asking…" : `Let ${who} change it`}
          </Button>
          <Button look="quiet" disabled={!connected} onClick={() => void client.request("pull.leave", { threadId, repo, comment: c.id }).then(refresh, refresh)}>
            Leave it
          </Button>
        </Line>
      )}
      {!writing && work?.state !== "change" && (
        <div className="flex flex-wrap gap-2">
          {number === undefined && (!answered || work !== null || claude.busy) && (
            <Button disabled={claude.busy || !connected || work?.state === "working"} onClick={ask}>
              {claude.busy || work?.state === "working" ? "Claude is reading…" : work?.state === "failed" ? "Try again" : "Let Claude answer"}
            </Button>
          )}
          <Button look="quiet" className={answered || number !== undefined ? "-ml-3" : ""} onClick={() => setWriting(true)}>
            Reply
          </Button>
        </div>
      )}
      {writing && (
        <form
          className="flex flex-col gap-2 rounded-lg border border-line bg-card px-3 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (send.busy || !connected || text.trim() === "") return;
            send.run(async (commandId) => {
              await client.request("pull.reply", { threadId, repo, number, to: c.id, text, commandId });
              setWriting(false);
              setText("");
              forget();
              close();
              refresh();
            });
          }}
        >
          <textarea
            aria-label={`Your answer to ${c.author}`}
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              send.fresh();
            }}
            className="field-sizing-content max-h-60 min-h-[60px] resize-none bg-transparent outline-none"
          />
          <ErrorText>{send.error}</ErrorText>
          <div className="flex gap-2">
            <Button look="main" type="submit" disabled={send.busy || !connected || text.trim() === ""}>
              {send.busy ? "Sending…" : "Send"}
            </Button>
            <Button look="quiet" disabled={send.busy} onClick={() => setWriting(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ErrorText>{claude.error ?? change.error}</ErrorText>
    </div>
  );
}

/** The same draft as in the Inbox. */
function Draft({ client, d, refresh }: { client: WsClient; d: NonNullable<PullTalk["reply"]>; refresh: () => void }) {
  const details = d.kind === "reply" ? d.details : null;
  const { say, off, error } = useSay(client, d, refresh);
  const [text, setText, forget] = useKept(replyKey(d.id), details?.draft ?? "");
  if (!details) return null;
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-ask/40 bg-card px-3 py-3">
      <p className="text-sm text-quiet">{details.by} wrote this answer. Nothing is sent until you press Send.</p>
      <ReplyText text={text} onChange={setText} disabled={off} />
      {details.because && <p className="text-sm text-quiet [overflow-wrap:anywhere]">How it knows: {visible(details.because)}</p>}
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button look="main" disabled={off || text.trim() === ""} onClick={() => say({ choice: "send", text })}>
          Send
        </Button>
        <Button
          look="quiet"
          disabled={off}
          onClick={() => {
            forget();
            say({ choice: "skip" });
          }}
        >
          Skip
        </Button>
      </div>
    </div>
  );
}
