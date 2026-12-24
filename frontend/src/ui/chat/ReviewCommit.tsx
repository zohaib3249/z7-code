import { useRef, useState } from "react";
import type { Review as ReviewState } from "../../../../shared/protocol.ts";
import { byRepo } from "../../logic/repos.ts";
import { plainError } from "../../logic/errors.ts";
import { type CommitOf, committedText, filesText, listed } from "../../logic/review.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { messageKey, Refused, useCommit, Who } from "../code/CommitBox.tsx";
import { GoAlong } from "../pull/GoAlong.tsx";
import { useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What is accepted becomes a commit: written by the user, by Claude, or made by whoever works in the chat. */
export function CommitPart({ client, threadId, data, off, work, say, toChat }: { client: WsClient; threadId: string; data: ReviewState; off: boolean; work: (what: () => Promise<void>) => Promise<void>; say: (words: string, bad?: boolean) => void; toChat: () => void }) {
  const who = useWho();
  const [picked, setPicked] = useState<string | null>(null);
  const [doing, setDoing] = useState<"commit" | "push" | "write" | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const ask = useOnce();
  const accepted = byRepo(data.accepted, data.inner);
  const all = [{ path: "", ...data }, ...data.inner];
  const repo = picked !== null && accepted.some((r) => r.path === picked) ? picked : (accepted[0]?.path ?? all.find((r) => (r.unsent ?? 0) > 0)?.path ?? "");
  const its = all.find((r) => r.path === repo) ?? all[0]!;
  const count = accepted.find((r) => r.path === repo)?.files.length ?? 0;
  const run = (kind: NonNullable<typeof doing>, what: () => Promise<void>) => {
    setDoing(kind);
    return work(what).finally(() => setDoing(null));
  };
  const { message, setMessage, commit, push, dialogs } = useCommit({ client, threadId, repo, work: run, say });
  const clash = data.open.some((f) => f.clash && (byRepo([f], data.inner)[0]?.path ?? "") === repo);
  const canCommit = !off && !clash && message.trim() !== "" && (count > 0 || its.going === "merge");
  const make = () => canCommit && commit({ all: false, head: its.head, ...(data.seen[repo] === undefined ? {} : { seen: data.seen[repo] }) });
  const write = () =>
    void run("write", async () => {
      const { text } = await client.request("code.message", { threadId, repo });
      const el = box.current;
      if (!el) return setMessage(text);
      // As if it was typed, so Cmd+Z brings back what stood there.
      el.focus();
      el.select();
      if (!document.execCommand("insertText", false, text)) setMessage(text);
    });
  const letCommit = () =>
    ask.run(async (commandId) => {
      await client.request("pull.fix", { threadId, repo, task: count > 0 ? "accepted" : "commit", commandId });
      toChat();
    });
  const unsent = its.unsent ?? 0;
  const writes = count > 0 || its.going === "merge";
  const letIt = (
    <Button look={writes ? "quiet" : "plain"} className="px-2.5!" disabled={off || ask.busy || clash} title={count > 0 ? `${who} commits exactly what you accepted, and says so in the chat` : `${who} commits all changes of this chat, and says so in the chat`} onClick={letCommit}>
      {ask.busy ? "Asking…" : `Let ${who} commit${count > 0 ? "" : " all"}`}
    </Button>
  );
  const send = unsent > 0 && data.chatBranch !== null && (
    <Button className="px-2.5!" disabled={off} title="Send the commits to GitHub" onClick={() => push()}>
      {doing === "push" ? "Pushing…" : `Push ${unsent}`}
    </Button>
  );
  if (!writes && data.open.length === 0 && !send) return dialogs;
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line px-4 py-2.5">
      {its.going === "rebase" || its.going === "other" ? (
        <p className="text-sm text-ask">Bringing commits over was begun in this folder and is not finished. Finish it in the terminal, or ask for it in the chat.</p>
      ) : (
        <>
          {its.going === "merge" && <p className="text-sm text-ask">{clash ? "Another branch is being brought in. Settle the files that both sides changed, then commit." : "Another branch was brought in. Commit to finish it."}</p>}
          {accepted.length > 1 && <Select aria-label="Commit in" value={repo} onPick={setPicked} options={accepted.map((r) => ({ value: r.path, label: `${r.path || "This repo"} (${filesText(r.files.length)} accepted)` }))} />}
          {writes && (
            <textarea
              ref={box}
              aria-label="What this commit changes"
              placeholder="What does it change?"
              rows={1}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                make();
              }}
              className="field field-sizing-content max-h-40 w-full resize-none text-sm"
            />
          )}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {writes ? (
              <Button look="quiet" className="px-2.5!" disabled={off || count === 0} title="Claude writes it from what is accepted" onClick={write}>
                {doing === "write" ? "Writing…" : "Write it"}
              </Button>
            ) : (
              data.open.length > 0 && <p className="mr-auto text-sm text-quiet">Accept what should go into the commit.</p>
            )}
            {writes && <span className="flex-1" />}
            {(writes || data.open.length > 0) && letIt}
            {send}
            {writes && (
              <Button look="main" className="px-2.5!" disabled={!canCommit} onClick={make}>
                {doing === "commit" ? "Committing…" : count === 0 ? "Commit" : `Commit ${filesText(count)}`}
              </Button>
            )}
          </div>
          <ErrorText>{ask.error}</ErrorText>
        </>
      )}
      {dialogs}
    </div>
  );
}

/** A commit in one of several repos, with the name the user knows it by. */
export interface Named extends CommitOf {
  name: string;
}
const keyOf = (c: Pick<CommitOf, "id" | "path">) => messageKey(c.id, c.path);
type Asking = { kind: "who"; at: Named; go: (me: Me) => void; stop: () => void } | { kind: "own"; at: Named; own: string[]; go: () => void; stop: () => void } | { kind: "refused"; words: string };
interface Me {
  name: string;
  email: string;
}

/** The commits of all repos of a chat: a message for each, made and sent one after the other. What fails in one stops none of the others. */
export function useCommits({ client, work, say }: { client: WsClient; work: (what: () => Promise<void>) => Promise<void>; say: (words: string, bad?: boolean) => void }) {
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>({});
  const [problems, setProblems] = useState<Readonly<Record<string, { words: string; full: string | null }>>>({});
  const [doing, setDoing] = useState<{ kind: "commit" | "push" | "write"; at: Named } | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  /** Told once, it counts for the other repos too. */
  const me = useRef<Me | null>(null);
  const textOf = (c: Named) => texts[keyOf(c)] ?? localStorage.getItem(keyOf(c)) ?? "";
  const setText = (c: Named, text: string) => {
    const key = keyOf(c);
    setTexts((t) => ({ ...t, [key]: text }));
    if (text === "") localStorage.removeItem(key);
    else localStorage.setItem(key, text);
  };
  const problem = (c: Named, words: string | null, full: string | null = null) =>
    setProblems(({ [keyOf(c)]: _, ...rest }) => (words === null ? rest : { ...rest, [keyOf(c)]: { words, full } }));
  const run = (what: () => Promise<void>) => void work(what).finally(() => setDoing(null));

  const commit = (list: readonly Named[], made: readonly string[] = [], not: readonly string[] = []): void =>
    run(async () => {
      const done = [...made];
      const failed = [...not];
      for (const [i, c] of list.entries()) {
        setDoing({ kind: "commit", at: c });
        problem(c, null);
        try {
          const send = () => client.request("code.commit", { threadId: c.id, repo: c.path, message: textOf(c), all: false, head: c.head, ...(c.seen === undefined ? {} : { seen: c.seen }) });
          let r = await send();
          if (r.state === "who" && me.current) {
            await client.request("code.who", { threadId: c.id, repo: c.path, ...me.current });
            r = await send();
          }
          if (r.state === "who") {
            const stop = () => {
              problem(c, "Git does not know your name yet, so nothing was committed here.");
              say(committedText(done, [...failed, ...list.slice(i).map((x) => x.name)]), true);
            };
            return setAsking({ kind: "who", at: c, go: (who) => ((me.current = who), commit(list.slice(i), done, failed)), stop });
          }
          if (r.state === "refused") {
            problem(c, "A check that runs before every commit of this repo said no.", r.words);
            failed.push(c.name);
            continue;
          }
          setText(c, "");
          done.push(c.name);
        } catch (err) {
          problem(c, plainError(err));
          failed.push(c.name);
        }
      }
      say(committedText(done, failed), failed.length > 0);
    });

  const push = (list: readonly Named[], sent: readonly string[] = [], sure: Named | null = null): void =>
    run(async () => {
      const done = [...sent];
      const failed: string[] = [];
      for (const [i, c] of list.entries()) {
        setDoing({ kind: "push", at: c });
        problem(c, null);
        try {
          const r = await client.request("pull.push", { threadId: c.id, repo: c.path, sure: sure !== null && keyOf(sure) === keyOf(c) });
          if ("own" in r) return setAsking({ kind: "own", at: c, own: r.own, go: () => push(list.slice(i), done, c), stop: () => say(done.length > 0 ? `The commits in ${listed(done)} are on GitHub. Nothing was sent from ${listed(list.slice(i).map((x) => x.name))}.` : "Nothing was sent.") });
          done.push(c.name);
        } catch (err) {
          problem(c, plainError(err));
          failed.push(c.name);
        }
      }
      say([done.length > 0 && `The commits in ${listed(done)} are on GitHub.`, failed.length > 0 && `Nothing was sent from ${listed(failed)}: it says there why.`].filter(Boolean).join(" "), failed.length > 0);
    });

  const write = (c: Named, box: HTMLTextAreaElement | null) =>
    run(async () => {
      setDoing({ kind: "write", at: c });
      const { text } = await client.request("code.message", { threadId: c.id, repo: c.path });
      if (!box) return setText(c, text);
      // As if it was typed, so Cmd+Z brings back what stood there.
      box.focus();
      box.select();
      if (!document.execCommand("insertText", false, text)) setText(c, text);
    });

  /** Commits all of them, once each has its words. */
  const commitAll = (list: readonly Named[], show: (id: string) => void) => {
    const empty = list.find((c) => textOf(c).trim() === "");
    if (!empty) return commit(list);
    show(empty.id);
    say(`Write what changes in ${empty.name}, then commit.`);
    requestAnimationFrame(() => document.getElementById(keyOf(empty))?.focus());
  };
  const close = (stop?: () => void) => (setAsking(null), stop?.());
  const dialogs = (
    <>
      {asking?.kind === "who" && <Who client={client} threadId={asking.at.id} repo={asking.at.path} done={(who) => (setAsking(null), asking.go(who))} onClose={() => close(asking.stop)} />}
      {asking?.kind === "own" && <GoAlong own={asking.own} repo={asking.at.name} send={() => (setAsking(null), asking.go())} onClose={() => close(asking.stop)} />}
      {asking?.kind === "refused" && <Refused words={asking.words} onClose={() => close()} />}
    </>
  );
  return { textOf, setText, problems, doing, commit, commitAll, push, write, seeWhy: (words: string) => setAsking({ kind: "refused", words }), dialogs };
}
export type CommitsDesk = ReturnType<typeof useCommits>;

/** What a repo's commit is about, under its files. */
export function CommitWords({ desk, at, off, enter }: { desk: CommitsDesk; at: Named; off: boolean; /** Cmd+Enter. */ enter: () => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const problem = desk.problems[keyOf(at)];
  const here = desk.doing && keyOf(desk.doing.at) === keyOf(at) ? desk.doing.kind : null;
  const mine = at.files > 0 || at.merge;
  return (
    <div className="flex flex-col gap-1 px-1.5 pt-1.5 pb-1">
      {at.not ? (
        <p className="text-sm text-ask">{at.not}</p>
      ) : (
        mine && (
          <>
            {at.merge && <p className="text-xs text-ask">Another branch was brought in. Commit to finish it.</p>}
            <div className="flex items-start gap-1">
              <textarea
                ref={box}
                id={keyOf(at)}
                aria-label={`What the commit in ${at.name} changes`}
                placeholder={`What changes in ${at.name}?`}
                rows={1}
                value={desk.textOf(at)}
                onChange={(e) => desk.setText(at, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
                  e.preventDefault();
                  if (!off) enter();
                }}
                className="field field-sizing-content max-h-28 min-w-0 flex-1 resize-none text-sm pointer-coarse:min-h-10"
              />
              <Button look="quiet" className="shrink-0 px-2!" disabled={off || at.files === 0} title={`Claude writes it from what is accepted in ${at.name}`} onClick={() => desk.write(at, box.current)}>
                {here === "write" ? "Writing…" : "Write it"}
              </Button>
            </div>
          </>
        )
      )}
      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 text-sm text-bad">
          <span className="[overflow-wrap:anywhere]">{problem.words}</span>
          {problem.full !== null && (
            <button type="button" onClick={() => desk.seeWhy(problem.full!)} className="underline underline-offset-2 pointer-coarse:min-h-10">
              See what it said
            </button>
          )}
        </div>
      )}
    </div>
  );
}
