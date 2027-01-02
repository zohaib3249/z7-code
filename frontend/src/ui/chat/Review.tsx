import { Fragment, use, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LineComment, Review as ReviewState, ReviewFile } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { inTreeOrder } from "../../logic/fileTree.ts";
import { byRepo } from "../../logic/repos.ts";
import { type At, commitsOf, doneText, filesText, forAll, listed, progress, shownOf, total } from "../../logic/review.ts";
import type { DiffOf } from "../../logic/route.ts";
import { nameOf } from "../../logic/tree.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, IconButton, Menu, type MenuItem, TextField } from "../bits.tsx";
import { SECRET, Sure } from "../code/CommitBox.tsx";
import { Row, Small } from "../code/Commits.tsx";
import { useAnswers, useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { NOT_FOR_US, Whole } from "../WholeScreen.tsx";
import { PlusMinus } from "./Changed.tsx";
import { ChangedTree } from "./ChangedTree.tsx";
import { Comment, RepoName } from "./Changes.tsx";
import { CommitPart, CommitWords, type Named, useCommits } from "./ReviewCommit.tsx";
import { FileView, type What } from "./ReviewFile.tsx";
import { doneOf, Progress, type RepoHere, RepoPart } from "./ReviewRepo.tsx";
import { Split } from "./Split.tsx";

const KEYS: [keys: string, what: string][] = [
  ["J, K", "Next and previous change"],
  ["], [", "Next and previous file"],
  ["A", "Accept the change, or the marked lines"],
  ["R", "Reject the change, or the marked lines"],
  ["Shift A, Shift R", "The same for the whole file"],
  ["C", "Comment on the change"],
  ["U", "Undo what was rejected last"],
  ["Esc", "Marks away"],
];
/** With more files a name is typed quicker than found. */
const FIND_FROM = 20;
/** What was opened last from a chat's Changes, to find it again when the user comes back. */
const places = new Map<string, At & { repo: string }>();
/** The repo the address named last. It counts once, so what the user picks after it stays. */
const named = new Map<string, string | null>();
const put = new Set<string>();

type OfOne = { repo: string; files: readonly ReviewFile[] };
type Decision = { lines?: number[] | null; version?: string; skipped?: readonly ReviewFile[]; sure?: boolean };

/** What the page knows of a repo without what is in it. The chat's own is the first. */
export type RepoGiven = Omit<RepoHere, "review" | "error"> & { comments: readonly LineComment[] };
/** Only in a chat with more than one. */
export interface Many {
  /** The repo that the address names. */
  at: string | null;
  toAgent: (threadId: string) => void;
  /** Null = no repo can be added here. */
  connect: (() => void) | null;
}

/** What is in no commit yet, in every repo of the chat: read it, accept or reject it in any size, and commit what is accepted. */
export function Review({ client, threadId, repos: given, many, locked, whole, open, toBranch, toChat, tabs, notices }: { client: WsClient; threadId: string; repos: readonly RepoGiven[]; many: Many | null; /** In the archive: only to read. */ locked: boolean; /** All changes are shown beside the list. Else it is only the list. */ whole: boolean; /** One file, before and after. */ open: (repo: string, diff: DiffOf) => void; toBranch: () => void; toChat: () => void; /** The switch to the whole branch. */ tabs: ReactNode; /** About the files of one repo. */ notices: (repo: string) => ReactNode }) {
  const { of, refresh } = useAnswers(client, "code.review", given.filter((r) => many === null || r.list?.state === "ready").map((r) => r.id), ["files"]);
  const repos = given.map((r): RepoHere & { comments: readonly LineComment[] } => ({ ...r, review: inOrderOfTree(of[r.id]?.data ?? null), error: of[r.id]?.error ?? null }));
  const reviewOf = (repo: string) => repos.find((r) => r.id === repo)?.review ?? null;
  const connected = useConnection(client) === "open";
  const [picked, setPicked] = useState<(At & { repo: string }) | null>(() => places.get(threadId) ?? null);
  const was = useRef(0);
  /** Folded repos. */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  /** By list ("repo accepted"), what the user folded or opened. Else it goes by what is left to do. */
  const [groups, setGroups] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** Files that are folded among all changes. */
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const [find, setFind] = useState("");
  const [asking, setAsking] = useState<{ kind: "all"; of: OfOne[] } | { kind: "secret"; run: () => void } | { kind: "keys" } | null>(null);
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Decided on already; the list doesn't know yet. */
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  /** What one press rejected in several repos comes back with one press. */
  const [together, setTogether] = useState<{ repo: string; id: string }[]>([]);
  const [, hide] = useState(0);
  const [el, setEl] = useState<HTMLElement | null>(null);
  /** A file that should come to the top. A new object goes there again. */
  const [goal, setGoal] = useState<{ id: string } | null>(null);
  const keysOf = useRef(new Map<string, (e: KeyboardEvent) => void>());
  const view = useRef<HTMLDivElement>(null);

  const shown = whole ? shownOf(repos, picked, was.current) : null;
  useLayoutEffect(() => {
    if (goal) view.current?.querySelector(`[data-file="${CSS.escape(goal.id)}"]`)?.scrollIntoView({ block: "start", container: "nearest" } as ScrollIntoViewOptions);
  }, [goal]);
  useEffect(() => {
    if (!shown) return;
    was.current = shown.index;
  });
  useEffect(() => {
    const all = Object.entries(of).flatMap(([id, a]) => (a?.data ? [...a.data.open.map(keyOf(id, false)), ...a.data.accepted.map(keyOf(id, true))] : []));
    setSettled((s) => (s.size === 0 ? s : new Set(all.filter((k) => s.has(k)))));
  }, [of]);
  const at = many?.at ?? null;
  useEffect(() => {
    if (named.get(threadId) === at) return;
    named.set(threadId, at);
    if (at === null || !el) return;
    requestAnimationFrame(() => el.querySelector(`[data-repo="${at}"]`)?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions));
  }, [threadId, at, el]);

  const off = busy || !connected || locked;
  const work = async (what: () => Promise<void>) => {
    if (busy) return;
    const inside = el?.contains(document.activeElement);
    setBusy(true);
    setSaid(null);
    try {
      await what();
    } catch (err) {
      setSaid({ words: plainError(err), bad: true });
    } finally {
      setBusy(false);
      refresh();
      // The button that was pressed is gone in a moment; the keys go on working.
      if (inside && !(document.activeElement instanceof HTMLTextAreaElement)) view.current?.focus({ preventScroll: true });
    }
  };
  const desk = useCommits({ client, work, say: (words, bad = false) => setSaid(words === "" ? null : { words, bad }) });

  const [only] = repos;
  if (!many && !only?.review)
    return (
      <>
        <Bar>{tabs}</Bar>
        <Blank title={only?.error ? "The changes could not be loaded" : "Loading…"}>
          {only?.error && (
            <>
              <ErrorText>{only.error}</ErrorText>
              <Button onClick={() => refresh()}>Try again</Button>
            </>
          )}
        </Blank>
      </>
    );

  const decide = (what: What, wanted: readonly OfOne[], { lines = null, version, skipped = [], sure = false }: Decision = {}): void => {
    const list = wanted.filter((w) => w.files.length > 0);
    if (off || list.length === 0) return;
    if (what === "accept" && !sure && list.some((w) => w.files.some((f) => f.secret))) return setAsking({ kind: "secret", run: () => decide(what, list, { lines, ...(version === undefined ? {} : { version }), sure: true }) });
    setAsking(null);
    void work(async () => {
      const all = { files: 0, left: [] as string[] };
      const gone: { repo: string; id: string }[] = [];
      try {
        for (const { repo, files } of list) {
          const r = await client.request("code.decide", { threadId: repo, what, files: files.map((f) => ({ path: f.path, from: f.from, version: version ?? f.version })), lines });
          all.files += r.files;
          all.left.push(...r.left);
          if (r.back !== undefined) gone.push({ repo, id: r.back });
          const left = new Set(r.left);
          if (lines === null) setSettled((s) => new Set([...s, ...files.filter((f) => !left.has(f.path)).map(keyOf(repo, what === "takeBack"))]));
        }
      } finally {
        if (what === "reject") setTogether(gone);
      }
      setSaid(doneText(what, all, skipped));
    });
  };
  /** In one repo, or in all of them. */
  const all = (what: "accept" | "reject", repo?: string) => {
    const from = repos.filter((r) => repo === undefined || r.id === repo);
    const of = from.map((r) => ({ repo: r.id, files: forAll(r.review?.open ?? []) }));
    const skipped = leftOut(from);
    if (of.every((o) => o.files.length === 0)) return setSaid(doneText(what, { files: 0, left: [] }, skipped));
    if (what === "reject") return setAsking({ kind: "all", of: of.filter((o) => o.files.length > 0) });
    decide(what, of, { skipped });
  };
  const rejects = repos.flatMap((r) => (r.review?.rejected && !put.has(r.review.rejected.id) ? [{ repo: r.id, ...r.review.rejected }] : []));
  const last = rejects.toSorted((a, b) => b.at - a.at).slice(0, 1);
  const group = together.length > 1 ? together.flatMap((t) => rejects.find((r) => r.id === t.id) ?? []) : [];
  const rejected = group.length === together.length && group.some((g) => g.id === last[0]?.id) ? group : last;
  const undo = () => rejected.length > 0 && !off && void work(async () => {
    let files = 0;
    const left: string[] = [];
    for (const { repo, id } of rejected) {
      const r = await client.request("code.rejectBack", { threadId: repo, id });
      files += r.files;
      left.push(...r.left);
    }
    setSaid(left.length > 0 ? { words: `${files > 0 ? `${filesText(files)} put back. ` : ""}${left.length === 1 ? `“${nameOf(left[0]!)}” was` : `${filesText(left.length)} were`} changed since, so ${left.length === 1 ? "it stays" : "they stay"} as now.`, bad: true } : null);
  });

  // As they stand in the list: by repo.
  const inOrder = (accepted: boolean) => repos.flatMap((r) => (r.review ? byRepo(accepted ? r.review.accepted : r.review.open, r.review.inner).flatMap((i) => i.files.map((file) => ({ repo: r.id, file }))) : []));
  const openFiles = inOrder(false);
  const acceptedFiles = inOrder(true);
  const groupOpen = (repo: (typeof repos)[number], accepted: boolean) => groups.get(`${repo.id} ${accepted}`) ?? (!accepted || repo.review?.open.length === 0);
  const setGroup = (repo: string, accepted: boolean, on: boolean) => setGroups((g) => new Map([...g, [`${repo} ${accepted}`, on]]));
  const pick = (repo: string, accepted: boolean, path: string) => {
    if (folded.has(repo)) fold(repo);
    setGroup(repo, accepted, true);
    setPicked({ repo, accepted, path });
    const id = idOf(repo, accepted, path);
    setShut((s) => new Set([...s].filter((x) => x !== id)));
    setGoal({ id });
  };
  /** From the list: among all changes, or on its own, before and after. */
  const see = (repo: string, accepted: boolean, f: ReviewFile) => {
    if (whole) return pick(repo, accepted, f.path);
    const at = { repo, accepted, path: f.path };
    places.set(threadId, at);
    setPicked(at);
    openOne(repo, accepted, f);
  };
  const openOne = (repo: string, accepted: boolean, f: ReviewFile) => open(repo, { of: accepted ? "staged" : "now", path: f.path, from: f.from });
  const fold = (repo: string) => setFolded(toggled(folded, repo));
  const go = (step: 1 | -1): boolean => {
    const list = shown?.accepted ? acceptedFiles : openFiles;
    const next = list[list.findIndex((f) => f.repo === shown?.repo && f.file.path === shown.path) + step];
    if (next) pick(next.repo, shown?.accepted ?? false, next.file.path);
    return next !== undefined;
  };
  const { done, all: count, words } = many ? total(repos) : progress(only!.review!);
  /** Not known yet whether there is anything. One whose folder is still fetched says so itself. */
  const loading = many !== null && count === 0 && repos.some((r) => !r.review && !r.error && (r.list === null || r.list.state === "ready"));
  const typed = find.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (f: ReviewFile) => typed.every((w) => f.path.toLowerCase().includes(w));
  const now = whole ? shown : picked;
  const row = (repo: (typeof repos)[number], f: ReviewFile, accepted: boolean, depth: number) => {
    const isOff = off || settled.has(keyOf(repo.id, accepted)(f));
    const n = repo.comments.filter((c) => c.path === f.path).length;
    const one = [{ repo: repo.id, files: [f] }];
    return (
      <Row
        key={f.path}
        path={f.path}
        from={f.from}
        kind={f.kind}
        secret={f.secret}
        depth={depth}
        on={now?.repo === repo.id && now.accepted === accepted && now.path === f.path}
        open={() => see(repo.id, accepted, f)}
        end={
          <span className="flex shrink-0 items-center gap-2 group-focus-within:hidden group-hover:hidden pointer-coarse:hidden">
            {n > 0 && (
              <span title={n === 1 ? "1 comment" : `${n} comments`} className="flex items-center gap-0.5 text-xs text-quiet">
                <Icon name="comment" size={11} />
                {n}
              </span>
            )}
            {f.clash ? <span className="text-xs text-ask">Both sides</span> : <PlusMinus plus={f.additions} minus={f.deletions} />}
          </span>
        }
      >
        {locked ? null : accepted ? (
          <Small icon="minus" label="Take back" disabled={isOff} onClick={() => (setGroup(repo.id, true, true), decide("takeBack", one))} />
        ) : (
          <>
            {!f.clash && <Small icon="undo" label="Reject this file" disabled={isOff} onClick={() => decide("reject", one)} />}
            <Small icon="check" label="Accept this file" disabled={isOff} onClick={() => decide("accept", one)} />
          </>
        )}
      </Row>
    );
  };
  /** The two lists of one repo. */
  const filesOf = (repo: (typeof repos)[number]) => {
    const { review } = repo;
    if (!review) return <p className="px-1.5 py-1 text-sm text-quiet">Loading…</p>;
    const list = (files: readonly ReviewFile[], accepted: boolean) => {
      if (files.length === 0) return null;
      const isOpen = find !== "" || groupOpen(repo, accepted);
      return (
        <section>
          <h4>
            <button type="button" aria-expanded={isOpen} onClick={() => setGroup(repo.id, accepted, !isOpen)} className="flex h-7 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-xs text-quiet hover:text-ink pointer-coarse:h-10">
              <Icon name={isOpen ? "down" : "right"} size={12} />
              {accepted ? "Accepted" : "To review"}
              <span className="tabular-nums">{files.length}</span>
            </button>
          </h4>
          {isOpen && (
            <div data-files>
              {byRepo(files.filter(fits), review.inner).map((r) => (
                <Fragment key={r.path}>
                  {review.inner.length > 0 && <RepoName repo={r} className="px-1.5 pt-1.5 pb-0.5" />}
                  <ChangedTree files={r.files} root={r.path} all={find !== ""} row={(f, depth) => row(repo, f, accepted, depth)} />
                </Fragment>
              ))}
            </div>
          )}
        </section>
      );
    };
    return (
      <>
        {list(review.open, false)}
        {list(review.accepted, true)}
        {review.more > 0 && <p className="px-1.5 py-2 text-xs text-quiet">{filesText(review.more)} more {review.more === 1 ? "is" : "are"} not listed. They show up once these are decided.</p>}
      </>
    );
  };
  const isSettled = shown !== null && settled.has(keyOf(shown.repo, shown.accepted)(shown.file));
  const keys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest(NOT_FOR_US)) return;
    const { key } = e;
    const one = shown && [{ repo: shown.repo, files: [shown.file] }];
    if (whole && (key === "]" || key === "[")) go(key === "]" ? 1 : -1);
    else if (key === "u") undo();
    else if (one && !isSettled && key === "A") decide(shown.accepted ? "takeBack" : "accept", one);
    else if (one && !shown.accepted && !shown.file.clash && !isSettled && key === "R") decide("reject", one);
    else {
      const its = shown && keysOf.current.get(idOf(shown.repo, shown.accepted, shown.path));
      if (its) return its(e);
      // It is folded, or not read yet.
      if (!shown || (key !== "j" && key !== "k")) return;
      go(key === "j" ? 1 : -1);
    }
    e.preventDefault();
  };
  const waiting = (r: (typeof repos)[number], to?: string) => {
    const has = (path: string, accepted: boolean) => (accepted ? r.review?.accepted : r.review?.open)?.some((f) => f.path === path) === true;
    return r.comments.length > 0 && <Waiting client={client} threadId={r.id} comments={r.comments} elsewhere={r.comments.filter((c) => !has(c.path, false) && !has(c.path, true))} pick={(path) => see(r.id, !has(path, false), (has(path, false) ? r.review!.open : r.review!.accepted).find((f) => f.path === path)!)} {...(to === undefined ? {} : { to })} />;
  };
  const commits: Named[] = many ? repos.flatMap((r) => commitsOf(r).map((c) => ({ ...c, name: c.path === "" ? r.name : `${r.name}, ${c.path}` }))) : [];
  const ready = commits.filter((c) => (c.files > 0 || c.merge) && c.not === null);
  const unsent = commits.filter((c) => c.unsent > 0);
  const commitAll = () => desk.commitAll(ready, (id) => folded.has(id) && fold(id));
  const itemsOf = (r: (typeof repos)[number]): MenuItem[] => {
    const its = commits.filter((c) => c.id === r.id);
    const mine = its.filter((c) => ready.includes(c));
    const sends = its.reduce((n, c) => n + c.unsent, 0);
    const to = r.place.part?.agent ? () => many!.toAgent(r.id) : null;
    return [
      ...(!locked && r.review && r.review.open.length > 0 ? [{ text: "Reject all here…", onPick: () => all("reject", r.id), tone: "bad" as const }] : []),
      ...(!locked && r.review && r.review.accepted.length > 0 ? [{ text: "Take back what is accepted here", onPick: () => decide("takeBack", [{ repo: r.id, files: r.review!.accepted }]) }] : []),
      ...(!off && mine.length > 0 && ready.length > mine.length ? [{ text: "Commit only here", onPick: () => desk.commitAll(mine, () => undefined) }] : []),
      ...(!off && sends > 0 ? [{ text: sends === 1 ? "Push 1 commit" : `Push ${sends} commits`, onPick: () => desk.push(its.filter((c) => c.unsent > 0)) }] : []),
      ...(!off && r.review && r.review.open.length + r.review.accepted.length > 0 ? [{ text: r.review.accepted.length > 0 ? "Let the agent commit what is accepted" : "Let the agent commit all", onPick: () => void work(async () => {
        await client.request("pull.fix", { threadId: r.id, task: r.review!.accepted.length > 0 ? "accepted" : "commit", commandId: crypto.randomUUID() });
        to ? to() : toChat();
      }) }] : []),
      ...(to ? [{ text: "Write to its agent", onPick: to }] : []),
    ];
  };
  const everyId = [...openFiles.map((f) => idOf(f.repo, false, f.file.path)), ...acceptedFiles.map((f) => idOf(f.repo, true, f.file.path))];
  const allShut = everyId.length > 0 && everyId.every((id) => shut.has(id));
  const files = (r: (typeof repos)[number], accepted: boolean) => {
    const review = r.review!;
    const list = accepted ? review.accepted : review.open;
    if (list.length === 0) return null;
    const isOpen = groupOpen(r, accepted);
    return (
      <section aria-label={accepted ? "Accepted" : "To review"}>
        {(accepted || review.accepted.length > 0) && (
          <h4 className="border-b border-line">
            <button type="button" aria-expanded={isOpen} onClick={() => setGroup(r.id, accepted, !isOpen)} className="flex min-h-9 w-full items-center gap-2 px-3 text-left text-sm text-quiet hover:text-ink">
              <Icon name={isOpen ? "down" : "right"} size={12} />
              {accepted ? "Accepted" : "To review"}
              <span className="tabular-nums">{list.length}</span>
            </button>
          </h4>
        )}
        {isOpen &&
          byRepo(list, review.inner).map((i) => (
            <Fragment key={i.path}>
              {review.inner.length > 0 && <RepoName repo={i} className="border-b border-line px-3 py-2" />}
              {i.files.map((f) => {
                const id = idOf(r.id, accepted, f.path);
                return (
                  <FileView
                    key={id}
                    id={id}
                    client={client}
                    threadId={r.id}
                    accepted={accepted}
                    file={f}
                    comments={r.comments.filter((c) => c.path === f.path)}
                    off={off}
                    isSettled={settled.has(keyOf(r.id, accepted)(f))}
                    locked={locked}
                    isNow={shown !== null && idOf(shown.repo, shown.accepted, shown.path) === id}
                    top={many !== null}
                    folded={shut.has(id)}
                    fold={() => setShut(toggled(shut, id))}
                    use={() => (picked?.repo === r.id && picked.accepted === accepted && picked.path === f.path) || setPicked({ repo: r.id, accepted, path: f.path })}
                    decide={(what, lines, version) => decide(what, [{ repo: r.id, files: [f] }], { lines, ...(version === undefined ? {} : { version }) })}
                    go={go}
                    open={() => openOne(r.id, accepted, f)}
                    onKeys={(run) => (run ? keysOf.current.set(id, run) : keysOf.current.delete(id))}
                  />
                );
              })}
            </Fragment>
          ))}
      </section>
    );
  };
  const pane = (
    <div ref={view} data-pane tabIndex={0} role="region" aria-label="All changes" className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-10 outline-none">
      {loading ? null : many && count === 0 ? (
        <Blank title="Nothing to review">
          <p className="text-quiet">Changes show up here as soon as a file is different from the last commit.</p>
          <Button onClick={toBranch}>Show the whole branches</Button>
        </Blank>
      ) : (
        repos.map((r) => {
          if (!many) return <Fragment key={r.id}>{r.review && [files(r, false), files(r, true)].map((x, i) => <Fragment key={i}>{x}</Fragment>)}</Fragment>;
          if (!r.review || r.review.open.length + r.review.accepted.length === 0) return null;
          const isOpen = !folded.has(r.id);
          return (
            <section key={r.id} aria-label={r.name}>
              <h3 className="sticky top-0 z-20 border-b border-line bg-canvas">
                <button type="button" aria-expanded={isOpen} onClick={() => fold(r.id)} className="flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left">
                  <Icon name={isOpen ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
                  <span className="shrink-0 font-medium">{r.name}</span>
                  {r.place.branch !== null && <span className="min-w-0 truncate font-mono text-xs text-quiet">{r.place.branch}</span>}
                  <span className="ml-auto shrink-0 text-xs text-quiet">{progress(r.review).words}</span>
                </button>
              </h3>
              {isOpen && files(r, false)}
              {isOpen && files(r, true)}
            </section>
          );
        })
      )}
    </div>
  );
  return (
    <div ref={setEl} onKeyDown={keys} className="flex min-h-0 flex-1 flex-col">
      <Bar>
        {tabs}
        <span className="min-w-0 flex-1" />
        {whole ? (
          count > 0 && (
            <Button look="quiet" className="px-2.5! max-sm:hidden" onClick={() => setShut(allShut ? new Set() : new Set(everyId))}>
              {allShut ? "Open all files" : "Fold all files"}
            </Button>
          )
        ) : (
          <SeeAll />
        )}
        {!locked && openFiles.length > 0 && (
          <Button className="px-2.5!" disabled={off} onClick={() => all("accept")}>
            Accept all
          </Button>
        )}
        <Menu label="More" className="pointer-coarse:size-10!" items={[...(!locked && openFiles.length > 0 ? [{ text: "Reject all…", onPick: () => all("reject"), tone: "bad" as const }] : []), ...(!locked && acceptedFiles.length > 0 ? [{ text: "Take back all that is accepted", onPick: () => decide("takeBack", repos.map((r) => ({ repo: r.id, files: r.review?.accepted ?? [] }))) }] : []), ...(many?.connect ? [{ text: "Add another repo", onPick: many.connect }] : []), ...(whole ? [{ text: "Keys", onPick: () => setAsking({ kind: "keys" }) }] : [])]} />
      </Bar>
      {!many && (
        <>
          {notices(only!.id)}
          <ErrorNote>{only!.error}</ErrorNote>
          {waiting(only!)}
        </>
      )}
      {!many && count === 0 ? (
        <Blank title={only!.review!.more > 0 ? "Too many files to list" : "Everything is committed"}>
          <p className="text-quiet">Changes show up here as soon as a file is different from the last commit.</p>
          <Button onClick={toBranch}>Show the whole branch</Button>
        </Blank>
      ) : (
        <Split
          pane={whole ? pane : null}
          list={<>
            <div className="sticky top-0 z-10 -mx-2.5 bg-page px-4 pt-1.5 pb-1">
              <p role="status" className="text-xs text-quiet">
                {loading ? "Loading…" : many && count === 0 && !repos.some((r) => r.review) ? "Nothing to review yet" : words}
              </p>
              <Progress done={done} all={count} />
            </div>
            {count > FIND_FROM && <TextField aria-label="Find a file" type="search" placeholder="Find a file" value={find} onChange={(e) => setFind(e.target.value)} className="my-1 min-h-7! w-full text-sm pointer-coarse:min-h-10!" />}
            {many
              ? repos.map((r) => (
                  <RepoPart key={r.id} client={client} repo={r} connected={connected} isOpen={!folded.has(r.id)} onOpen={() => fold(r.id)} toAgent={r.place.part?.agent ? () => many.toAgent(r.id) : null} about={doneOf(r)} accept={!locked && r.review && r.review.open.length > 0 ? { label: `Accept all in ${r.name}`, run: () => all("accept", r.id), off } : null} items={itemsOf(r)} again={() => refresh(r.id)}>
                    {notices(r.id)}
                    {waiting(r, r.place.part?.agent ? `the agent in ${r.name}` : undefined)}
                    {r.review && r.review.open.length + r.review.accepted.length + r.review.more === 0 ? <p className="px-1.5 pb-1 text-sm text-quiet">{(r.review.unsent ?? 0) > 0 && r.review.chatBranch !== null ? "Everything is committed, and not on GitHub yet." : "Everything is committed."}</p> : filesOf(r)}
                    {!locked && commits.filter((c) => c.id === r.id).map((c) => <CommitWords key={c.path} desk={desk} at={c} off={off} enter={commitAll} />)}
                  </RepoPart>
                ))
              : filesOf(only!)}
            {find !== "" && ![...openFiles, ...acceptedFiles].some((f) => fits(f.file)) && <p className="px-1.5 py-2 text-sm text-quiet">No changed file has this in its name.</p>}
            {many?.connect && (
              <Button look="quiet" className="mt-1 px-1.5!" onClick={many.connect}>
                <Icon name="plus" size={13} />
                Add another repo or folder
              </Button>
            )}
          </>}
        />
      )}
      {rejected.length > 0 && !locked && (
        <div className="flex min-h-9 items-center gap-2 border-t border-line pr-2 pl-4 text-sm">
          <span className="min-w-0 flex-1 truncate" title={rejected[0]!.path}>
            Rejected: {rejected.length > 1 ? `${filesText(rejected.reduce((n, r) => n + r.files, 0))} in ${rejected.length} repos` : `${rejected[0]!.files === 1 ? nameOf(rejected[0]!.path) : filesText(rejected[0]!.files)}${many ? ` in ${repos.find((r) => r.id === rejected[0]!.repo)?.name}` : ""}`}
          </span>
          <Button look="quiet" className="px-2!" disabled={off} title="Put it back (U). Possible until the app is closed" onClick={undo}>
            Undo
          </Button>
          <IconButton icon="close" label="Don't show this" onClick={() => (rejected.forEach((r) => put.add(r.id)), hide((n) => n + 1))} />
        </div>
      )}
      {said && (
        <p role={said.bad ? "alert" : "status"} className={`border-t border-line px-4 py-2 text-sm [overflow-wrap:anywhere] ${said.bad ? "text-bad" : "text-quiet"}`}>
          {said.words}
        </p>
      )}
      {!locked && !many && <CommitPart client={client} threadId={threadId} data={only!.review!} off={off} work={work} say={(w, bad = false) => setSaid({ words: w, bad })} toChat={toChat} />}
      {!locked && many && (ready.length > 0 || unsent.length > 0 || openFiles.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-line px-4 py-2.5">
          {ready.length === 0 && openFiles.length > 0 && <p className="mr-auto text-sm text-quiet">Accept what should go into the commits.</p>}
          {unsent.length > 0 && (
            <Button className="px-2.5!" disabled={off} title={`Send the commits in ${listed(unsent.map((c) => c.name))} to GitHub`} onClick={() => desk.push(unsent)}>
              {desk.doing?.kind === "push" ? `Pushing ${desk.doing.at.name}…` : unsent.length === 1 ? `Push ${unsent[0]!.unsent} in ${unsent[0]!.name}` : `Push in ${unsent.length} repos`}
            </Button>
          )}
          {ready.length > 0 && (
            <Button look="main" className="px-2.5!" disabled={off} title={`One commit in each: ${listed(ready.map((c) => c.name))}`} onClick={commitAll}>
              {desk.doing?.kind === "commit" ? `Committing in ${desk.doing.at.name}…` : `Commit ${filesText(ready.reduce((n, c) => n + c.files, 0))} in ${ready.length === 1 ? ready[0]!.name : `${ready.length} repos`}`}
            </Button>
          )}
        </div>
      )}
      {desk.dialogs}
      {asking?.kind === "all" && (
        <Sure title={`Reject the changes in ${filesText(asking.of.reduce((n, o) => n + o.files.length, 0))}${many ? ` in ${asking.of.length === 1 ? repos.find((r) => r.id === asking.of[0]!.repo)?.name : `${asking.of.length} repos`}` : ""}?`} go="Reject all" run={() => decide("reject", asking.of, { skipped: leftOut(repos.filter((r) => asking.of.some((o) => o.repo === r.id))) })} onClose={() => setAsking(null)}>
          The files go back to what you accepted, or to the last commit. New files go to the Trash. You can undo it here until the app is closed.
        </Sure>
      )}
      {asking?.kind === "secret" && (
        <Sure title="Accept a file with passwords?" go="Accept it" run={asking.run} onClose={() => setAsking(null)}>
          {SECRET}
        </Sure>
      )}
      {asking?.kind === "keys" && (
        <Dialog title="Keys" onClose={() => setAsking(null)}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 p-4 text-sm">
            {KEYS.map(([k, what]) => (
              <Fragment key={k}>
                <dt className="font-mono text-quiet">{k}</dt>
                <dd>{what}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="px-4 pb-4 text-sm text-quiet">They work once you clicked into the changes. A click on a line number marks the line, with Shift all lines up to it. On a touch screen tap the first number, then the last.</p>
        </Dialog>
      )}
    </div>
  );
}

const ordered = new WeakMap<ReviewState, ReviewState>();
/** Its files as they stand in the list, so "next" is the one below. */
function inOrderOfTree(review: ReviewState | null): ReviewState | null {
  if (!review) return null;
  const known = ordered.get(review);
  if (known) return known;
  const sort = (files: readonly ReviewFile[]) => byRepo(files, review.inner).flatMap((r) => inTreeOrder(r.files));
  const made = { ...review, open: sort(review.open), accepted: sort(review.accepted) };
  ordered.set(review, made);
  return made;
}
/** One file in the page. */
const idOf = (repo: string, accepted: boolean, path: string) => `${repo} ${accepted} ${path}`;
const keyOf = (repo: string, accepted: boolean) => (f: ReviewFile) => `${repo} ${accepted} ${f.path} ${f.version}`;
const toggled = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => (set.has(id) ? new Set([...set].filter((x) => x !== id)) : new Set([...set, id]));
/** What "all" leaves for the user to decide. */
const leftOut = (repos: readonly RepoHere[]): ReviewFile[] =>
  repos.flatMap((r) => {
    const open = r.review?.open ?? [];
    const files = forAll(open);
    return open.filter((f) => !files.includes(f));
  });
export const Bar = ({ children }: { children: ReactNode }) => <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line py-1.5 pr-2.5 pl-4">{children}</div>;
const ErrorNote = ({ children }: { children: string | null }) =>
  children ? (
    <div className="border-b border-line px-4 py-2">
      <ErrorText>{children}</ErrorText>
    </div>
  ) : null;

/** Opens all changes on the whole screen. */
export function SeeAll() {
  const page = use(Whole);
  return (
    page && (
      <Button className="px-2.5!" title="All changed files on one page, on the whole screen" onClick={page.open}>
        <Icon name="full" size={14} />
        See all changes
      </Button>
    )
  );
}

/** Comments that go along with the next message, also those on files that are not in the list. */
function Waiting({ client, threadId, comments, elsewhere, pick, to }: { client: WsClient; threadId: string; comments: readonly LineComment[]; elsewhere: readonly LineComment[]; pick: (path: string) => void; /** Who gets them. Left out = whoever answers in this chat. */ to?: string }) {
  const answers = useWho();
  const who = to ?? answers;
  return (
    <details className={`shrink-0 border-b border-line text-sm ${to === undefined ? "px-4" : "px-1.5"}`}>
      <summary className="flex min-h-8 items-center text-quiet pointer-coarse:min-h-10 hover:text-ink">{comments.length === 1 ? "1 comment goes" : `${comments.length} comments go`} to {who} with your next message</summary>
      <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto pb-2.5">
        {comments.map((c) => (
          <li key={c.id}>
            {elsewhere.includes(c) ? (
              <p className="text-xs text-quiet [overflow-wrap:anywhere]">{c.path}, not in this list any more</p>
            ) : (
              <button type="button" onClick={() => pick(c.path)} className="text-left text-xs text-accent [overflow-wrap:anywhere] hover:underline">
                {c.path}, line {c.line}
              </button>
            )}
            <Comment client={client} threadId={threadId} comment={c} />
          </li>
        ))}
      </ul>
    </details>
  );
}
