import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { ChangedFile, CommitState, PastCommit, WorkFile } from "../../../../shared/protocol.ts";
import { age } from "../../logic/sidebar.ts";
import type { Desk } from "../../logic/desk.ts";
import { plainError } from "../../logic/errors.ts";
import { diffText, type DiffOf } from "../../logic/route.ts";
import { byRepo, repoOf } from "../../logic/repos.ts";
import { folderOf, nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ChangedTree, STEP } from "../chat/ChangedTree.tsx";
import { RepoName } from "../chat/Changes.tsx";
import { Select } from "../Select.tsx";
import { Blank, Button, ErrorText, IconButton } from "../bits.tsx";
import { useAnswer, useConnection, useNow } from "../hooks.ts";
import { Icon, type IconName } from "../icons.tsx";
import { SECRET, Sure, useCommit } from "./CommitBox.tsx";
import { FileKind } from "./FileKind.tsx";
import { KIND, TONE } from "./Tree.tsx";

const PARTS = { now: "Not committed", branch: "This branch", history: "History" } as const;
type Part = keyof typeof PARTS;

export interface CommitsProps {
  client: WsClient;
  threadId: string;
  desk: Desk;
  /** Everything that is different since the branch began. */
  branch: { files: ChangedFile[]; more: number; base: string | null };
  shown: DiffOf | null;
  locked: boolean;
  /** `code.state`, as the page keeps it. */
  state: { data: CommitState | null; error: string | null; refresh: () => void };
  /** The history of this file is asked for; null = of the branch. */
  historyOf: string | null;
  setHistoryOf: (path: string | null) => void;
  show: (diff: DiffOf) => void;
  toPull: () => void;
  say: (words: string, bad?: boolean) => void;
}

/** What is different, putting it into commits, and what was before. */
export function Commits(props: CommitsProps) {
  const { historyOf, branch, shown, show, state } = props;
  const [part, setPart] = useState<Part>(shown?.of === "branch" ? "branch" : "now");
  const [picked, setPicked] = useState<string | null>(null);
  const inner = state.data?.inner ?? [];
  const changed = byRepo(state.data?.files ?? [], inner);
  // Where something is to commit, until the user picks.
  const repo = historyOf !== null && part === "history" ? repoOf(historyOf, inner) : picked !== null && (picked === "" || inner.some((r) => r.path === picked)) ? picked : (changed[0]?.path ?? "");
  const its = inner.find((r) => r.path === repo);
  useEffect(() => {
    if (historyOf !== null) setPart("history");
  }, [historyOf]);
  // Opened from somewhere else: the list is the one it stands in.
  const kind = typeof shown?.of === "string" ? shown.of : null;
  useEffect(() => {
    if (kind !== null) setPart(kind === "branch" ? "branch" : "now");
  }, [kind]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="group" aria-label="Which changes" className="tabs h-9 px-3 *:min-h-0!">
        {(Object.keys(PARTS) as Part[]).map((id) => (
          <button key={id} type="button" aria-pressed={part === id} onClick={() => (setPart(id), id === "history" && part === "history" && props.setHistoryOf(null))}>
            {PARTS[id]}
            {id === "now" && (state.data?.files.length ?? 0) > 0 && ` ${state.data!.files.length + state.data!.more}`}
          </button>
        ))}
      </div>
      {inner.length > 0 && part !== "branch" && (
        <Select
          aria-label="Repo"
          className="mx-2.5 mt-2"
          value={repo}
          options={["", ...inner.map((r) => r.path)].map((path) => {
            const count = changed.find((r) => r.path === path)?.files.length ?? 0;
            const unsent = (path === "" ? state.data?.unsent : inner.find((r) => r.path === path)?.unsent) ?? 0;
            const has = [count > 0 && `${count} changed`, unsent > 0 && `${unsent} to push`].filter(Boolean).join(", ");
            return { value: path, label: `${path || "This repo"}${has && ` (${has})`}` };
          })}
          onPick={(path) => (setPicked(path), props.setHistoryOf(null))}
        />
      )}
      {part === "now" ? (
        state.data ? (
          <NotCommitted key={repo} {...props} repo={repo} stay={() => setPicked(repo)} state={{ ...state.data, ...(its && { head: its.head, branch: its.branch, unsent: its.unsent, going: its.going }), files: changed.find((r) => r.path === repo)?.files ?? [] }} refresh={state.refresh} />
        ) : (
          <Blank title={state.error ? "The changes could not be loaded" : "Loading…"}>
            {state.error && (
              <>
                <ErrorText>{state.error}</ErrorText>
                <Button onClick={state.refresh}>Try again</Button>
              </>
            )}
          </Blank>
        )
      ) : part === "branch" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
          <p className="px-1.5 pb-1.5 text-xs text-quiet">Everything that is different since the branch began{branch.base ? ` from ${branch.base}` : ""}, committed or not.</p>
          {branch.files.length === 0 && <p className="px-1.5 text-sm text-quiet">Nothing is different yet.</p>}
          {byRepo(branch.files, inner).map((r) => (
            <Fragment key={r.path}>
              {inner.length > 0 && <RepoName repo={r} className="px-1.5 pt-2 pb-1" />}
              <ChangedTree files={r.files} root={r.path} row={(f, depth) => <Row path={f.path} from={f.from} kind={f.kind} secret={f.secret} depth={depth} on={shown?.of === "branch" && shown.path === f.path} open={() => show({ of: "branch", path: f.path, from: f.from })} />} />
            </Fragment>
          ))}
          {branch.more > 0 && <p className="px-1.5 py-2 text-xs text-quiet">{branch.more.toLocaleString("en")} more files are not listed.</p>}
        </div>
      ) : (
        <History key={`${repo}:${historyOf ?? ""}`} {...props} repo={repo} path={historyOf} />
      )}
    </div>
  );
}

/** A changed file in a list. `children` = what can be done with it, `end` = what is always seen of it. */
export function Row({ path, from, kind, secret, on, open, end, depth, children }: { path: string; from: string | null; kind: ChangedFile["kind"]; secret: boolean; on: boolean; open: () => void; end?: ReactNode; /** In a tree, where the folders stand above it. */ depth?: number; children?: ReactNode }) {
  const word = KIND[kind];
  return (
    <div style={depth === undefined ? undefined : { paddingLeft: 6 + depth * STEP }} className={`group flex h-6 items-center gap-1.5 rounded-sm pr-1 pl-1.5 text-sm [content-visibility:auto] pointer-coarse:h-10 ${on ? "bg-picked" : "hover:bg-hover"}`}>
      <button type="button" aria-current={on || undefined} onClick={open} title={`${from ? `${from} is now ${path}` : path} (${word.toLowerCase()})`} className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left">
        {secret ? <Icon name="lock" size={14} className="mx-px shrink-0 text-quiet" /> : <FileKind path={path} />}
        <span className={`${depth === undefined ? "max-w-[75%] shrink-0" : "min-w-0"} truncate ${kind === "deleted" ? "line-through" : ""}`}>{nameOf(path)}</span>
        {depth === undefined && <span className="min-w-0 truncate text-xs text-quiet">{folderOf(path)}</span>}
      </button>
      {children && <span className="hidden shrink-0 group-focus-within:flex group-hover:flex pointer-coarse:flex">{children}</span>}
      {end}
      <span aria-label={word} className={`w-4 shrink-0 text-center text-xs ${TONE[kind]}`}>
        {word.charAt(0)}
      </span>
    </div>
  );
}

export const Small = ({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled: boolean }) => <IconButton icon={icon} label={label} onClick={onClick} disabled={disabled} className="size-6! rounded-md! pointer-coarse:size-10!" />;

/** `state` holds only what is in this repo. */
function NotCommitted({ client, threadId, desk, shown, locked, show, say, toPull, repo, stay, state, refresh }: Omit<CommitsProps, "state"> & { repo: string; /** It has nothing to commit in a moment, but the user is still at it. */ stay: () => void; state: CommitState; refresh: () => void }) {
  const [busy, setBusy] = useState<"commit" | "push" | "list" | null>(null);
  const [asking, setAsking] = useState<{ kind: "discard"; files: WorkFile[] } | { kind: "secret"; files: WorkFile[] } | null>(null);
  const connected = useConnection(client) === "open";
  const staged = state.files.filter((f) => f.staged !== null);
  const clash = state.files.filter((f) => f.clash);
  const now = state.files.filter((f) => f.now !== null && !f.clash);
  const off = busy !== null || !connected || locked;

  const work = async (kind: NonNullable<typeof busy>, what: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(kind);
    try {
      await what();
    } catch (err) {
      say(plainError(err), true);
    } finally {
      setBusy(null);
      refresh();
    }
  };
  const put = (files: WorkFile[], on: boolean, sure = false) => {
    if (on && !sure && files.some((f) => f.secret)) return setAsking({ kind: "secret", files });
    setAsking(null);
    void work("list", async () => void (await client.request("code.stage", { threadId, paths: files.map((f) => f.path), on })));
  };
  const discard = (files: WorkFile[]) => {
    setAsking(null);
    void work("list", async () => {
      // Text that is not saved belongs to the change that goes.
      for (const f of files) if (desk.getState().unsaved.has(f.path)) desk.drop(f.path);
      await client.request("code.discard", { threadId, paths: files.map((f) => f.path) });
      say(files.length === 1 ? `The change in ${nameOf(files[0]!.path)} is thrown away.${files[0]!.unknown ? " The file is in the Trash." : ""}` : `The changes in ${files.length} files are thrown away. New files are in the Trash.`);
    });
  };
  const { message, setMessage, commit: make, push, dialogs } = useCommit({ client, threadId, repo, work, say });
  const commit = () =>
    make({ all: staged.length === 0 && state.going !== "merge", head: state.head }, async () => {
      stay();
      const open = [...desk.getState().docs.values()].filter((d) => d.unsaved).length;
      if (open > 0) await desk.saveAll();
      if ([...desk.getState().docs.values()].some((d) => d.unsaved)) return say("Some open files could not be saved, so nothing was committed. Look at them first.", true), null;
      return open > 0 ? ` ${open === 1 ? "One open file was" : `${open} open files were`} saved first.` : "";
    });

  const count = staged.length > 0 ? staged.length : now.length + state.more;
  const section = (title: string, files: WorkFile[], actions: ReactNode, of: "now" | "staged", rowActions: (f: WorkFile) => ReactNode) =>
    files.length > 0 && (
      <section aria-label={title} className="pt-2">
        <header className="flex h-7 items-center pr-1 pl-1.5">
          <h3 className="flex-1 text-xs text-quiet">
            {title} {files.length}
          </h3>
          {!locked && actions}
        </header>
        <ChangedTree
          files={files}
          root={repo}
          row={(f, depth) => (
          <Row depth={depth} path={f.path} from={f.from} kind={(of === "staged" ? f.staged : f.now)!} secret={f.secret} on={shown?.of === of && shown.path === f.path} open={() => show({ of, path: f.path, from: of === "staged" ? f.from : null })}>
            {!locked && rowActions(f)}
          </Row>
          )}
        />
      </section>
    );
  return (
    <>
      <div className="flex flex-col gap-1.5 border-b border-line px-2.5 py-2">
        {state.going === "rebase" || state.going === "other" ? (
          <p className="text-xs text-ask">Bringing commits over was begun in this folder and is not finished. Finish it in the terminal, or ask for it in the chat.</p>
        ) : (
          !locked && (
            <>
              {state.going === "merge" && <p className="text-xs text-ask">{clash.length > 0 ? "Another branch is being brought in. Settle the files below, then commit." : "Another branch was brought in. Commit to finish it."}</p>}
              <textarea
                aria-label="What this commit changes"
                placeholder="What does it change?"
                value={message}
                rows={Math.min(8, Math.max(2, message.split("\n").length))}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && message.trim() !== "" && count > 0 && !off) {
                    e.preventDefault();
                    commit();
                  }
                }}
                className="field w-full resize-none text-sm"
              />
              <div className="flex gap-1.5">
                <Button look="main" className="flex-1 text-xs!" disabled={off || message.trim() === "" || clash.length > 0 || (count === 0 && state.going !== "merge")} onClick={commit}>
                  {busy === "commit" ? "Committing…" : staged.length > 0 ? `Commit ${staged.length === 1 ? "1 file" : `${staged.length} files`}` : "Commit all"}
                </Button>
                {(state.unsent ?? 0) > 0 && state.chatBranch !== null && (
                  <Button className="text-xs!" disabled={off} title="Send the commits to GitHub" onClick={() => push()}>
                    {busy === "push" ? "Pushing…" : `Push ${state.unsent}`}
                  </Button>
                )}
              </div>
            </>
          )
        )}
        {repo === "" && state.unsent === 0 && state.chatBranch !== null && state.files.length === 0 && (
          <button type="button" onClick={toPull} className="self-start text-xs text-accent underline-offset-2 hover:underline">
            Everything is on GitHub. Show the pull request
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
        {state.files.length === 0 && <p className="px-1.5 pt-3 text-sm text-quiet">Everything {repo && `in ${repo} `}is committed.</p>}
        {section("Changed on both sides", clash, null, "now", (f) => (
          <Small icon="check" label="It is settled: accept it" disabled={off} onClick={() => put([f], true)} />
        ))}
        {section("Accepted", staged, <Small icon="minus" label="Take all back" disabled={off} onClick={() => put(staged, false)} />, "staged", (f) => (
          <Small icon="minus" label="Take back" disabled={off} onClick={() => put([f], false)} />
        ))}
        {section(
          "To review",
          now,
          <>
            <Small icon="undo" label="Throw all of these away" disabled={off} onClick={() => setAsking({ kind: "discard", files: now })} />
            <Small icon="check" label="Accept all" disabled={off} onClick={() => put(now.filter((f) => !f.secret), true)} />
          </>,
          "now",
          (f) => (
            <>
              <Small icon="undo" label="Throw this change away" disabled={off} onClick={() => setAsking({ kind: "discard", files: [f] })} />
              <Small icon="check" label="Accept this file" disabled={off} onClick={() => put([f], true)} />
            </>
          ),
        )}
        {state.more > 0 && <p className="px-1.5 py-2 text-xs text-quiet">{state.more.toLocaleString("en")} more files are not listed. “Commit all” takes them too.</p>}
      </div>
      {asking?.kind === "discard" && (
        <Sure title={asking.files.length === 1 ? `Throw away the change in ${nameOf(asking.files[0]!.path)}?` : `Throw away the changes in ${asking.files.length} files?`} go="Throw away" run={() => discard(asking.files)} onClose={() => setAsking(null)}>
          {asking.files.every((f) => f.unknown) ? `${asking.files.length === 1 ? "It is a new file and goes" : "They are new files and go"} to the Trash. You can put ${asking.files.length === 1 ? "it" : "them"} back from there.` : `${asking.files.length === 1 ? "The file goes back to how it was" : "The files go back to how they were"} ${asking.files.some((f) => f.staged) ? "when it was put into the commit" : "at the last commit"}. This can't be taken back.${asking.files.some((f) => f.unknown) ? " New files go to the Trash." : ""}`}
        </Sure>
      )}
      {asking?.kind === "secret" && (
        <Sure title="Accept a file with passwords?" go="Accept it" run={() => put(asking.files, true, true)} onClose={() => setAsking(null)}>
          {SECRET}
        </Sure>
      )}
      {dialogs}
    </>
  );
}

function History({ client, threadId, repo, path, shown, show, setHistoryOf }: CommitsProps & { repo: string; path: string | null }) {
  const [older, setOlder] = useState<{ commits: PastCommit[]; more: boolean } | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useNow();
  const { data, error, refresh } = useAnswer(client, "code.log", { threadId, path, skip: 0, repo }, ["files"]);
  const head = data?.commits[0]?.sha;
  // A new commit moves everything one further.
  useEffect(() => setOlder(null), [head]);
  if (!data) return <Blank title={error ? "The history could not be loaded" : "Loading…"}>{error && <Button onClick={refresh}>Try again</Button>}</Blank>;
  const commits = [...data.commits, ...(older?.commits ?? [])];
  const more = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await client.request("code.log", { threadId, path, skip: commits.length, repo });
      setOlder({ commits: [...(older?.commits ?? []), ...next.commits], more: next.more });
      setProblem(null);
    } catch (err) {
      setProblem(plainError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
      {path !== null && (
        <p className="flex items-center gap-1 px-1.5 pb-1 text-xs text-quiet">
          <span className="min-w-0 flex-1 truncate" title={path}>
            Only {nameOf(path)}
          </span>
          <button type="button" onClick={() => setHistoryOf(null)} className="text-accent hover:underline">
            Show all
          </button>
        </p>
      )}
      {commits.length === 0 && <p className="px-1.5 text-sm text-quiet">{path === null ? "Nothing was committed yet." : "This file was never committed."}</p>}
      {commits.map((c) => (
        <div key={c.sha}>
          {c.sha === data.start && path === null && <p className="my-1.5 border-t border-line px-1.5 pt-1.5 text-xs text-quiet">The branch began here</p>}
          <button
            type="button"
            aria-expanded={path === null ? opened === c.sha : undefined}
            title={[c.subject, c.body].filter(Boolean).join("\n\n")}
            onClick={() => (c.file ? show({ of: { commit: c.sha }, path: c.file.path, from: c.file.from }) : setOpened(opened === c.sha ? null : c.sha))}
            className={`flex w-full flex-col rounded-md px-1.5 py-1.5 text-left hover:bg-hover ${c.file && typeof shown?.of === "object" && shown.of.commit === c.sha ? "bg-picked" : ""}`}
          >
            <span className="w-full truncate text-sm">{c.subject || "Without a word"}</span>
            <span className="w-full truncate text-xs text-quiet">
              {c.author}, {age(c.at, now)}
              {c.unsent && <span className="text-ask"> · only here</span>}
            </span>
          </button>
          {opened === c.sha && path === null && <InCommit client={client} threadId={threadId} repo={repo} commit={c} shown={shown} show={show} />}
        </div>
      ))}
      <ErrorText>{problem}</ErrorText>
      {(older ?? data).more && (
        <Button look="quiet" className="mt-1 text-xs!" disabled={busy} onClick={() => void more()}>
          {busy ? "Loading…" : "Show older"}
        </Button>
      )}
    </div>
  );
}

function InCommit({ client, threadId, repo, commit, shown, show }: { client: WsClient; threadId: string; repo: string; commit: PastCommit; shown: DiffOf | null; show: (diff: DiffOf) => void }) {
  const { data, error } = useAnswer(client, "code.commitFiles", { threadId, sha: commit.sha, repo }, []);
  return (
    <div className="mb-1 ml-2 border-l border-line pl-1.5">
      {commit.body && <p className="px-1.5 py-1 text-xs whitespace-pre-wrap text-quiet [overflow-wrap:anywhere]">{commit.body}</p>}
      {error ? <ErrorText>{error}</ErrorText> : !data && <p className="px-1.5 text-xs text-quiet">Loading…</p>}
      {data?.files.length === 0 && <p className="px-1.5 text-xs text-quiet">It changes no files.</p>}
      {data?.files.map((f) => {
        const diff: DiffOf = { of: { commit: commit.sha }, path: f.path, from: f.from };
        return <Row key={f.path} path={f.path} from={f.from} kind={f.kind} secret={f.secret} on={shown !== null && diffText(shown) === diffText(diff)} open={() => show(diff)} />;
      })}
    </div>
  );
}
