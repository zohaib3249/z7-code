import { Fragment, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LineComment, Review as ReviewState, ReviewFile, ReviewLine } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { placeComments, sideOf } from "../../logic/lineComments.ts";
import { byRepo } from "../../logic/repos.ts";
import { type At, between, changedOf, doneText, filesText, forAll, groups, progress, shownFile } from "../../logic/review.ts";
import { folderOf, nameOf } from "../../logic/tree.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, IconButton, Menu, TextField } from "../bits.tsx";
import { SECRET, Sure, useCommit } from "../code/CommitBox.tsx";
import { Row, Small } from "../code/Commits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { useAnswer, useConnection, useOnce, useWidth } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { PlusMinus } from "./Changed.tsx";
import { Comment, CommentBox, NOT_SHOWN, RepoName } from "./Changes.tsx";

type What = "accept" | "takeBack" | "reject";
const DO: Record<What, string> = { accept: "Accept", takeBack: "Take back", reject: "Reject" };
const SAY = { inner: "This folder is a repo of its own. Another version of it is used now.", gone: "Nothing is different here any more." };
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
/** The list stands beside the file from this width on. */
const BESIDE = 760;
/** What was open in a chat's Changes, for when the user comes back to the tab. */
const places = new Map<string, At>();
const put = new Set<string>();

/** What is in no commit yet: read it, accept or reject it in any size, and commit what is accepted. */
export function Review({ client, threadId, comments, locked, open, toBranch, toChat, tabs, notices }: { client: WsClient; threadId: string; comments: readonly LineComment[]; /** In the archive: only to read. */ locked: boolean; open: (path: string) => void; toBranch: () => void; toChat: () => void; /** The switch to the whole branch. */ tabs: ReactNode; notices: ReactNode }) {
  const { data, error, refresh } = useAnswer(client, "code.review", { threadId }, ["files"]);
  const connected = useConnection(client) === "open";
  const [picked, setPicked] = useState<At | null>(() => places.get(threadId) ?? null);
  const was = useRef(0);
  const [showAccepted, setShowAccepted] = useState(false);
  const [find, setFind] = useState("");
  const [asking, setAsking] = useState<{ kind: "all"; files: ReviewFile[] } | { kind: "secret"; run: () => void } | { kind: "keys" } | null>(null);
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Decided on already; the list doesn't know yet. */
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [, hide] = useState(0);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const beside = useWidth(el) >= BESIDE;
  const [listWidth, setListWidth] = useSize("changes-list-width", 270, 180, () => (el?.clientWidth ?? 800) / 2);
  const [listHeight, setListHeight] = useSize("changes-list-height", 176, 72, () => (el?.clientHeight ?? 700) * 0.6);
  const view = useRef<HTMLDivElement>(null);

  const shown = data && shownFile(data, picked, was.current);
  useEffect(() => {
    if (!shown) return;
    was.current = shown.index;
    places.set(threadId, { accepted: shown.accepted, path: shown.path });
  });
  useEffect(() => {
    if (data) setSettled((s) => (s.size === 0 ? s : new Set([...data.open.map(keyOf(false)), ...data.accepted.map(keyOf(true))].filter((k) => s.has(k)))));
  }, [data]);

  if (!data)
    return (
      <>
        <Bar>{tabs}</Bar>
        <Blank title={error ? "The changes could not be loaded" : "Loading…"}>
          {error && (
            <>
              <ErrorText>{error}</ErrorText>
              <Button onClick={refresh}>Try again</Button>
            </>
          )}
        </Blank>
      </>
    );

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
      if (inside) view.current?.focus({ preventScroll: true });
    }
  };
  const decide = (what: What, files: readonly ReviewFile[], { lines = null, version, skipped = [], sure = false }: { lines?: number[] | null; version?: string; skipped?: readonly ReviewFile[]; sure?: boolean } = {}): void => {
    if (off || files.length === 0) return;
    if (what === "accept" && !sure && files.some((f) => f.secret)) return setAsking({ kind: "secret", run: () => decide(what, files, { lines, ...(version === undefined ? {} : { version }), sure: true }) });
    setAsking(null);
    void work(async () => {
      const r = await client.request("code.decide", { threadId, what, files: files.map((f) => ({ path: f.path, from: f.from, version: version ?? f.version })), lines });
      const left = new Set(r.left);
      if (lines === null) setSettled((s) => new Set([...s, ...files.filter((f) => !left.has(f.path)).map(keyOf(what === "takeBack"))]));
      setSaid(doneText(what, r, skipped));
    });
  };
  const all = (what: "accept" | "reject") => {
    const files = forAll(data.open);
    const skipped = data.open.filter((f) => !files.includes(f));
    if (files.length === 0) return setSaid(doneText(what, { files: 0, left: [] }, skipped));
    if (what === "reject") return setAsking({ kind: "all", files });
    decide(what, files, { skipped });
  };
  const undo = () => data.rejected && !off && void work(async () => {
    const r = await client.request("code.rejectBack", { threadId, id: data.rejected!.id });
    setSaid(r.left.length > 0 ? { words: `${r.files > 0 ? `${filesText(r.files)} put back. ` : ""}${r.left.length === 1 ? `“${nameOf(r.left[0]!)}” was` : `${filesText(r.left.length)} were`} changed since, so ${r.left.length === 1 ? "it stays" : "they stay"} as now.`, bad: true } : null);
  });

  // As they stand in the list: by repo.
  const openFiles = byRepo(data.open, data.inner).flatMap((r) => r.files);
  const go = (step: 1 | -1): boolean => {
    const list = shown?.accepted ? data.accepted : openFiles;
    const next = list[list.findIndex((f) => f.path === shown?.path) + step];
    if (next) setPicked({ accepted: shown?.accepted ?? false, path: next.path });
    return next !== undefined;
  };
  const { done, all: count, words } = progress(data);
  const typed = find.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (f: ReviewFile) => typed.every((w) => f.path.toLowerCase().includes(w));
  const row = (f: ReviewFile, accepted: boolean) => {
    const isOff = off || settled.has(keyOf(accepted)(f));
    const n = comments.filter((c) => c.path === f.path).length;
    return (
      <Row
        key={f.path}
        path={f.path}
        from={f.from}
        kind={f.kind}
        secret={f.secret}
        on={shown?.accepted === accepted && shown.path === f.path}
        open={() => setPicked({ accepted, path: f.path })}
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
          <Small icon="minus" label="Take back" disabled={isOff} onClick={() => decide("takeBack", [f])} />
        ) : (
          <>
            {!f.clash && <Small icon="undo" label="Reject this file" disabled={isOff} onClick={() => decide("reject", [f])} />}
            <Small icon="check" label="Accept this file" disabled={isOff} onClick={() => decide("accept", [f])} />
          </>
        )}
      </Row>
    );
  };
  const rows = (files: readonly ReviewFile[], accepted: boolean) =>
    byRepo(files.filter(fits), data.inner).map((r) => (
      <Fragment key={r.path}>
        {data.inner.length > 0 && <RepoName repo={r} className="px-1.5 pt-1.5 pb-0.5" />}
        {r.files.map((f) => row(f, accepted))}
      </Fragment>
    ));
  const listKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-files] > div > button:first-child")];
    const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, dialog, [popover]")) return;
    const { key } = e;
    if (key === "]" || key === "[") go(key === "]" ? 1 : -1);
    else if (key === "u") undo();
    else if (shown && !settled.has(keyOf(shown.accepted)(shown.file)) && key === "A") decide(shown.accepted ? "takeBack" : "accept", [shown.file]);
    else if (shown && !shown.accepted && !shown.file.clash && !settled.has(keyOf(false)(shown.file)) && key === "R") decide("reject", [shown.file]);
    else return;
    e.preventDefault();
  };
  const elsewhere = comments.filter((c) => !data.open.some((f) => f.path === c.path) && !data.accepted.some((f) => f.path === c.path));
  const rejected = data.rejected && !put.has(data.rejected.id) ? data.rejected : null;
  return (
    <div ref={setEl} onKeyDown={keys} className="flex min-h-0 flex-1 flex-col">
      <Bar>
        {tabs}
        <span className="min-w-0 flex-1" />
        {!locked && openFiles.length > 0 && (
          <Button className="px-2.5!" disabled={off} onClick={() => all("accept")}>
            Accept all
          </Button>
        )}
        <Menu label="More" items={[...(!locked && openFiles.length > 0 ? [{ text: "Reject all…", onPick: () => all("reject"), tone: "bad" as const }] : []), ...(!locked && data.accepted.length > 0 ? [{ text: "Take back all that is accepted", onPick: () => decide("takeBack", data.accepted) }] : []), { text: "Keys", onPick: () => setAsking({ kind: "keys" }) }]} />
      </Bar>
      {notices}
      <ErrorNote>{error}</ErrorNote>
      {comments.length > 0 && <Waiting client={client} threadId={threadId} comments={comments} elsewhere={elsewhere} pick={(path) => setPicked({ accepted: !data.open.some((f) => f.path === path), path })} />}
      {count === 0 ? (
        <Blank title={data.more > 0 ? "Too many files to list" : "Everything is committed"}>
          <p className="text-quiet">Changes show up here as soon as a file is different from the last commit.</p>
          <Button onClick={toBranch}>Show the whole branch</Button>
        </Blank>
      ) : (
        <div className={`flex min-h-0 flex-1 ${beside ? "" : "flex-col"}`}>
          <nav aria-label="Changed files" onKeyDown={listKeys} style={beside ? { width: listWidth } : { maxHeight: listHeight }} className="shrink-0 overflow-y-auto px-2.5 pb-1.5">
            <div className="sticky top-0 z-10 -mx-2.5 bg-page px-4 pt-1.5 pb-1">
              <p role="status" className="text-xs text-quiet">
                {words}
              </p>
              <div className="mt-1 h-0.5 overflow-hidden rounded-full bg-line">
                <div className="h-full bg-good" style={{ width: `${(done / count) * 100}%` }} />
              </div>
            </div>
            {count > FIND_FROM && <TextField aria-label="Find a file" type="search" placeholder="Find a file" value={find} onChange={(e) => setFind(e.target.value)} className="my-1 min-h-7! w-full text-sm" />}
            <div data-files>{rows(data.open, false)}</div>
            {data.accepted.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={showAccepted || shown?.accepted === true}
                  onClick={(e) => {
                    const button = e.currentTarget;
                    const opens = !(showAccepted || shown?.accepted);
                    if (shown?.accepted) setPicked(null);
                    setShowAccepted(opens);
                    if (opens) requestAnimationFrame(() => button.scrollIntoView({ block: "start" }));
                  }}
                  className="mt-1 scroll-mt-9 flex h-7 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-xs text-quiet hover:text-ink"
                >
                  <Icon name={showAccepted || shown?.accepted ? "down" : "right"} size={12} />
                  Accepted {data.accepted.length}
                </button>
                {(showAccepted || shown?.accepted) && <div data-files>{rows(data.accepted, true)}</div>}
              </>
            )}
            {find !== "" && ![...data.open, ...data.accepted].some(fits) && <p className="px-1.5 py-2 text-sm text-quiet">No changed file has this in its name.</p>}
            {data.more > 0 && <p className="px-1.5 py-2 text-xs text-quiet">{filesText(data.more)} more {data.more === 1 ? "is" : "are"} not listed. They show up once these are decided.</p>}
          </nav>
          {beside ? <Divider label="Width of the list of files" size={listWidth} onSize={setListWidth} grows="right" /> : <Divider label="Height of the list of files" size={listHeight} onSize={setListHeight} grows="down" />}
          {shown ? (
            <FileView
              key={`${shown.accepted} ${shown.path}`}
              client={client}
              threadId={threadId}
              accepted={shown.accepted}
              file={shown.file}
              comments={comments.filter((c) => c.path === shown.path)}
              off={off}
              isSettled={settled.has(keyOf(shown.accepted)(shown.file))}
              locked={locked}
              region={view}
              decide={(what, lines, version) => decide(what, [shown.file], { lines, ...(version === undefined ? {} : { version }) })}
              go={go}
              open={() => open(shown.path)}
            />
          ) : (
            <div ref={view} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 overflow-y-auto outline-none">
              <Blank title={words}>
                <p className="text-quiet">Write below what they change, then commit.</p>
              </Blank>
            </div>
          )}
        </div>
      )}
      {rejected && !locked && (
        <div className="flex min-h-9 items-center gap-2 border-t border-line pr-2 pl-4 text-sm">
          <span className="min-w-0 flex-1 truncate" title={rejected.path}>
            Rejected: {rejected.files === 1 ? nameOf(rejected.path) : filesText(rejected.files)}
          </span>
          <Button look="quiet" className="px-2!" disabled={off} title="Put it back (U). Possible until the app is closed" onClick={undo}>
            Undo
          </Button>
          <IconButton icon="close" label="Don't show this" onClick={() => (put.add(rejected.id), hide((n) => n + 1))} />
        </div>
      )}
      {said && (
        <p role={said.bad ? "alert" : "status"} className={`border-t border-line px-4 py-2 text-sm [overflow-wrap:anywhere] ${said.bad ? "text-bad" : "text-quiet"}`}>
          {said.words}
        </p>
      )}
      {!locked && <CommitPart client={client} threadId={threadId} data={data} off={off} work={work} say={(w, bad = false) => setSaid({ words: w, bad })} toChat={toChat} />}
      {asking?.kind === "all" && (
        <Sure title={`Reject the changes in ${filesText(asking.files.length)}?`} go="Reject all" run={() => decide("reject", asking.files, { skipped: data.open.filter((f) => !asking.files.includes(f)) })} onClose={() => setAsking(null)}>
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
          <p className="px-4 pb-4 text-sm text-quiet">They work once you clicked into the changes. A click on a line number marks the line, with Shift all lines up to it.</p>
        </Dialog>
      )}
    </div>
  );
}

const keyOf = (accepted: boolean) => (f: ReviewFile) => `${accepted} ${f.path} ${f.version}`;
const Bar = ({ children }: { children: ReactNode }) => <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line py-1.5 pr-2.5 pl-4">{children}</div>;
const ErrorNote = ({ children }: { children: string | null }) =>
  children ? (
    <div className="border-b border-line px-4 py-2">
      <ErrorText>{children}</ErrorText>
    </div>
  ) : null;

/** Comments that go along with the next message, also those on files that are not in the list. */
function Waiting({ client, threadId, comments, elsewhere, pick }: { client: WsClient; threadId: string; comments: readonly LineComment[]; elsewhere: readonly LineComment[]; pick: (path: string) => void }) {
  const who = useWho();
  return (
    <details className="shrink-0 border-b border-line px-4 text-sm">
      <summary className="flex min-h-8 items-center text-quiet hover:text-ink">{comments.length === 1 ? "1 comment goes" : `${comments.length} comments go`} to {who} with your next message</summary>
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
