import { useCallback, useEffect, useRef, useState } from "react";
import { atWork } from "../../../../shared/states.ts";
import type { Pull, PullView } from "../../../../shared/team.ts";
import { leftText } from "../../logic/copies.ts";
import { dayText } from "../../logic/day.ts";
import { careful, inTheWay, isIn, isMoving, isSeveral, isUnsent, many, type PullPlace, pullPlaceText, readPullPlace, reposOf, repoText, worksOf } from "../../logic/pull.ts";
import { plainError } from "../../logic/errors.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { inMergeOrder, orderText, type Place, pullRow, wholePull, type WholePull } from "../../logic/parts.ts";
import { age } from "../../logic/sidebar.ts";
import { visible } from "../../logic/tools.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Blank, Button, ErrorText, Pill, type PillTone, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { lastAnswer, useAnswer, useConnection, useNow, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Outside } from "../inbox/DecisionView.tsx";
import { useKept } from "../inbox/kept.ts";
import { Touches } from "../chat/Changes.tsx";
import { AllPulls, type PullKind } from "./AllPulls.tsx";
import { StartList, useGroups } from "./StartList.tsx";
import { ReviewLine } from "./AskMenu.tsx";
import { GoAlong } from "./GoAlong.tsx";
import { NewFrom } from "./NewFrom.tsx";
import { Notes } from "./Notes.tsx";
import { OtherPull } from "./OtherPull.tsx";
import { AskClaude, Checks, Comments, Line, LINE_TEXT, MergeBar, type Part } from "./PullParts.tsx";
import { Back, type InOne, PullTabs } from "./PullTabs.tsx";
import { usePull } from "./usePull.ts";
import { WriteWords } from "./WriteWords.tsx";

type Waits = { waitsFor: readonly string[] | undefined };
interface Props {
  client: WsClient;
  data: ThreadData;
  connected: boolean;
  /** The page shows the chat, for example on a phone. */
  toChat: () => void;
  /** Another repo of the chat should be merged first and is not. */
  early?: string | null;
  /** What the tab shows, from the address. */
  pr: string | null | undefined;
  show: (patch: { pr: string | null }) => void;
  /** The next message of this chat. */
  draft: ChatDraft;
}
export interface Pulls {
  views: Readonly<Record<string, PullView>>;
  errors: Readonly<Record<string, string>>;
  refresh: () => void;
}
const ABOUT: readonly string[] = ["pulls", "files", "decisions", "jobs"];

/** Those of all repos of a chat, also while none of them is open. */
export function usePulls(client: WsClient, threadIds: readonly string[], look: boolean): Pulls {
  const key = threadIds.join(" ");
  const [state, setState] = useState<Omit<Pulls, "refresh">>(() => ({ views: Object.fromEntries(threadIds.flatMap((id) => { const last = lastAnswer("pull.get", { threadId: id }); return last ? [[id, last]] : []; })), errors: {} }));
  const connected = useConnection(client) === "open";
  const latest = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++latest.current;
    for (const threadId of key.split(" ").filter(Boolean))
      client.request("pull.get", { threadId }).then(
        (view) => mine === latest.current && setState(({ views, errors: { [threadId]: _, ...errors } }) => ({ views: { ...views, [threadId]: view }, errors })),
        (err: unknown) => mine === latest.current && setState((s) => ({ ...s, errors: { ...s.errors, [threadId]: plainError(err) } })),
      );
  }, [client, key]);
  useEffect(() => {
    if (!connected || key === "") return;
    refresh();
    const off = client.onChanged((what) => what !== null && ABOUT.includes(what) && refresh());
    return () => {
      latest.current += 1;
      off();
    };
  }, [client, connected, key, refresh]);
  const fast = Object.values(state.views).some((v) => isMoving(v.pull));
  useEffect(() => {
    if (!look || key === "") return;
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), fast ? 16_000 : 60_000);
    return () => clearInterval(timer);
  }, [look, key, fast, refresh]);
  return { ...state, refresh };
}

/** "1/2": how many of them are merged; the colour says whether the next step is the user's. */
export const PullCount = ({ whole }: { whole: WholePull }) => (
  <span className={`relative text-xs tabular-nums ${whole.needs > 0 ? "text-ask" : whole.merged === whole.all ? "text-good" : "text-quiet"}`} title={whole.text}>
    <span aria-hidden>
      {whole.merged}/{whole.all}
    </span>
    <span className="sr-only">{whole.text}</span>
  </span>
);

/** All of a chat that works in more than one repo, in the order they are merged. */
export function PullList({ places, pulls, open }: { places: readonly Place[]; pulls: Pulls; open: (threadId: string) => void }) {
  const whole = wholePull(places, pulls.views);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-3 px-5 py-4">
        <h2 role="status" className="text-base font-medium">
          {whole?.text ?? "Pull requests"}
        </h2>
        <ul className="rows">
          {inMergeOrder(places).map((p) => {
            const view = pulls.views[p.threadId];
            const row = view && pullRow(view);
            const pull = view?.pull && view.pull.state !== "closed" ? view.pull : null;
            const order = orderText(p, places);
            return (
              <li key={p.threadId} className="flex items-center gap-3 px-0! has-[>button+button]:pr-4!">
                <button type="button" onClick={() => open(p.threadId)} className="flex mx-0! min-w-0 flex-1 flex-col gap-1 px-4 py-3 text-left hover:bg-hover">
                  <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{p.repo}</span>
                    {p.branch !== null && <span className="min-w-0 truncate font-mono text-xs text-quiet">{p.branch}</span>}
                    {pull && row && (
                      <span className="ml-auto">
                        <Pill tone={row.tone satisfies PillTone}>{row.words}</Pill>
                      </span>
                    )}
                  </span>
                  <span className={`[overflow-wrap:anywhere] ${pull ? "" : "text-quiet"}`}>{pull ? `${pull.number} ${visible(pull.title)}` : (row?.words ?? (pulls.errors[p.threadId] ? "Could not be loaded" : "Loading…"))}</span>
                  {row && row.more.length > 0 && <span className="text-sm text-quiet">{row.more.join(", ")}</span>}
                  {order !== null && <span className="text-sm text-quiet [overflow-wrap:anywhere]">{order}</span>}
                </button>
                {!pull && row?.needs && (
                  <Button className="shrink-0" onClick={() => open(p.threadId)}>
                    Create pull request
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {Object.keys(pulls.errors).length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <ErrorText>{Object.values(pulls.errors)[0]}</ErrorText>
            <Button look="quiet" onClick={pulls.refresh}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The words for it in the head of the chat, once there is something to send or to see. */
export interface PullWords {
  text: string;
  merged: boolean;
  send: boolean;
}
export function usePullWords(client: WsClient, /** Null = it has no repo. */ threadId: string | null): PullWords | null {
  const { data } = usePull(client, threadId, "", false);
  if (!data) return null;
  const works = worksOf(data);
  if (works.some((r) => r.path !== "")) {
    if (works.some(isUnsent)) return { text: "Create pull request", merged: false, send: true };
    return { text: works.length === 1 ? `Pull request ${works[0]!.pull!.number}` : "Pull requests", merged: works.every(isIn), send: false };
  }
  if (data.not !== null) return null;
  if (data.pull && data.pull.state !== "closed") return { text: `Pull request ${data.pull.number}`, merged: data.pull.state === "merged", send: false };
  return data.here && data.here.commits > 0 ? { text: "Create pull request", merged: false, send: true } : null;
}

export function PullButton({ words, whole = null, shown, open }: { words: PullWords | null; /** Where all stand, in a chat with more than one repo. */ whole?: WholePull | null; /** The tab is open already. */ shown: boolean; open: () => void }) {
  if (shown) return null;
  if (whole)
    return (
      <Button onClick={open}>
        Pull requests
        <PullCount whole={whole} />
      </Button>
    );
  if (!words) return null;
  return (
    <Button look={words.send ? "main" : "plain"} onClick={open}>
      {words.text}
      {words.merged && <span className="text-good">Merged</span>}
    </Button>
  );
}

export function PullPanel(props: Props) {
  const { client, data, pr, show } = props;
  const own = usePull(client, data.thread.id, "", true);
  const repos = own.data ? reposOf(own.data) : [];
  const works = own.data ? worksOf(own.data) : [];
  const [picked, setPicked] = useState<string | null>(null);
  // Stays while one of them is looked at.
  const [kind, setKind] = useState<PullKind>("open");
  const first = (works.find((r) => !isIn(r)) ?? works[0])?.path ?? null;
  // It stays there when that one is merged.
  useEffect(() => setPicked((was) => was ?? first), [first]);
  const repo = picked !== null && repos.some((r) => r.path === picked) ? picked : "";
  const { groups, left, problem, refresh } = useGroups(client, data.thread.id, own.data);
  const several = groups !== null && isSeveral(groups);
  const start = readPullPlace(pr).at === "start";
  const pick = (path: string, to: PullPlace = OWN) => {
    setPicked(path);
    show({ pr: pullPlaceText(to) });
  };
  if (start && own.data && groups === null) return <Blank title="Loading…" />;
  if (start && several)
    return (
      <StartList
        client={client}
        threadId={data.thread.id}
        kind={kind}
        setKind={setKind}
        groups={groups}
        left={left}
        problem={problem}
        repos={repos}
        own={own.data?.pull?.state === "open" ? own.data.pull.number : null}
        refresh={refresh}
        open={(path, number) => pick(path, number === null ? OWN : { ...OWN, number })}
        all={(path) => pick(path, { at: "all" })}
      />
    );
  return (
    <>
      {repos.length > 0 && (
        <div className="px-5 pt-4 pb-1">
          <Select aria-label="Repo" className="max-w-full" value={repo} options={repos.map((r) => ({ value: r.path, label: repoText(r) }))} onPick={(path) => pick(path)} />
        </div>
      )}
      {repo === "" ? <Shown {...props} kind={kind} setKind={setKind} several={several} repo="" answer={own} waits={works.filter((r) => !isIn(r)).map((r) => r.path || "the repo itself")} /> : <Inner key={repo} {...props} kind={kind} setKind={setKind} several={several} repo={repo} waits={works.filter((r) => !isIn(r)).map((r) => r.path || "the repo itself")} />}
    </>
  );
}

interface Kinds {
  kind: PullKind;
  setKind: (kind: PullKind) => void;
}
/** The one of this chat. */
const OWN = { at: "one", number: null, section: "overview", item: null } as const;

const Inner = (props: Props & Kinds & { several: boolean; repo: string; waits: readonly string[] }) => <Shown {...props} answer={usePull(props.client, props.data.thread.id, props.repo, true)} />;

/** The chat's own, or what the address names: all of the repo, a new one, another one. */
function Shown(props: Props & Kinds & { /** There is a list of all to go back to. */ several: boolean; repo: string; answer: ReturnType<typeof usePull>; waits: readonly string[] }) {
  const { client, data, connected, toChat, repo, answer, pr, show, draft, several, kind, setKind } = props;
  const view = answer.data;
  const read = readPullPlace(pr);
  const place = read.at === "start" ? OWN : read;
  const own = view?.pull?.number ?? null;
  const go = (to: PullPlace) => show({ pr: pullPlaceText(to) });
  // The chat's own has more to offer than the same one from the list.
  const open = (number: number) => go({ at: "one", number: number === own ? null : number, section: "overview", item: null });
  const part: Part = { client, threadId: data.thread.id, repo, connected, refresh: answer.refresh, toChat };
  const isOwn = place.at === "one" && (place.number === null || place.number === own);
  const all = `All in ${view?.on?.name ?? "this repo"}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {(!isOwn || view?.on) && (
        <div className="flex min-h-10 shrink-0 items-center border-b border-line px-5">
          {place.at === "all" ? <Back onClick={() => (several ? show({ pr: null }) : go(OWN))}>{several ? "All pull requests" : "This chat"}</Back> : isOwn ? (
            <>
              {several && <Back onClick={() => show({ pr: null })}>All pull requests</Back>}
            <button type="button" onClick={() => go({ at: "all" })} className="ml-auto flex min-h-8 items-center gap-1 text-sm text-quiet hover:text-ink">
              {all}
              <Icon name="right" size={12} />
            </button>
            </>
          ) : (
            <Back onClick={() => (several && place.at === "one" ? show({ pr: null }) : go({ at: "all" }))}>{several && place.at === "one" ? "All pull requests" : all}</Back>
          )}
        </div>
      )}
      {place.at === "all" ? (
        <AllPulls {...part} kind={kind} setKind={setKind} own={own} open={open} make={(branch) => go({ at: "new", branch })} />
      ) : place.at === "new" ? (
        <NewFrom {...part} branch={place.branch} pick={(branch) => go({ at: "new", branch })} open={open} />
      ) : isOwn ? (
        <Own {...props} part={part} section={place.section} item={place.item} go={(section, item = null) => go({ at: "one", number: null, section, item })} />
      ) : (
        <OtherPull key={place.number} {...part} number={place.number!} draft={draft} section={place.section} item={place.item} go={(section, item = null) => go({ ...place, section, item })} />
      )}
    </div>
  );
}

/** `waits` = the repos of this chat that are not merged. */
function Own({ client, data, connected, early = null, repo, answer, waits, draft, part, section, item, go }: Props & { repo: string; answer: ReturnType<typeof usePull>; waits: readonly string[]; part: Part } & Pick<InOne, "section" | "item" | "go">) {
  const threadId = data.thread.id;
  const { data: view, error, refresh } = answer;
  if (!view) {
    return error ? (
      <Blank title="The pull request could not be loaded">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </Blank>
    ) : (
      <Blank title="Loading…" />
    );
  }
  if (view.not !== null) {
    return (
      <Blank title="No pull request here">
        <p className="text-quiet">{view.not}</p>
      </Blank>
    );
  }
  const working = ["running", "queued", "waiting"].includes(data.thread.runState);
  const { pull } = view;
  const all = (
    <div className="flex flex-col gap-6 px-5 py-5">
      {(view.problem || error) && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>{view.problem ?? error}</ErrorText>
          <Button look="quiet" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
      {pull?.state === "open" && <ReviewLine client={client} pull={pull} />}
      {pull?.state === "open" && <Open {...part} waitsFor={data.thread.waitsFor} view={view} pull={pull} working={working} early={early} />}
      {pull?.state === "merged" && <Merged {...part} pull={pull} here={view.here !== null} waits={waits} />}
      {pull?.state === "closed" && <p className="text-quiet">It was closed without a merge. The branch is still there, so you can open a new one.</p>}
      {view.earlier && (
        <p className="text-quiet">
          This branch had pull request {view.earlier.number} before (merged {dayText(view.earlier.mergedAt)}). <Outside url={view.earlier.url}>Open on GitHub</Outside>
        </p>
      )}
      {(!pull || pull.state === "closed") && view.problem === null && <NewPull {...part} waitsFor={data.thread.waitsFor} view={view} working={working} />}
      {view.here && view.here.commits > 0 && pull?.state !== "merged" && <Reach client={client} threadId={threadId} />}
      {pull && pull.state === "open" && <Checks {...part} pull={pull} working={working} />}
      {pull && <Comments {...part} pull={pull} comments={view.comments} />}
      {(!pull || pull.state === "open") && <Notes client={client} threadId={threadId} connected={connected} />}
    </div>
  );
  return pull ? <PullTabs {...part} pull={pull} mine section={section} item={item} go={go} draft={draft} overview={all} /> : all;
}

/** Other repos that may feel it, as beside the changes. */
function Reach({ client, threadId }: { client: WsClient; threadId: string }) {
  const { data } = useAnswer(client, "changes.get", { threadId }, ["files"]);
  return data && data.files.length > 0 ? <Touches client={client} threadId={threadId} version={data.version} className="" /> : null;
}

/** What is only on this computer, or only on GitHub. */
function Differences({ view, working, push, ...part }: Part & Waits & { view: PullView; working: boolean; /** An open pull request gets new commits. */ push: boolean }) {
  const who = useWho();
  const { client, threadId, repo, connected, refresh, toChat } = part;
  const send = useOnce();
  const take = useOnce();
  const [own, setOwn] = useState<string[] | null>(null);
  const { here } = view;
  if (!here) return view.pull ? null : <p className="text-quiet">The folder of this branch is not on this computer any more. Write something in the chat to get it back.</p>;
  const count = here.toPush.length + here.more;
  const sendThem = (sure: boolean) => {
    setOwn(null);
    send.run(async () => {
      const r = await client.request("pull.push", { threadId, repo, sure });
      if ("own" in r) return setOwn(r.own);
      refresh();
    });
  };
  return (
    <>
      {here.unsaved > 0 && (
        <Line>
          <p className={LINE_TEXT}>
            {many(here.unsaved, "changed file")} {here.unsaved === 1 ? "is" : "are"} not committed, so {here.unsaved === 1 ? "it stays" : "they stay"} on this computer.
          </p>
          {working ? <span className="text-sm text-quiet">{atWork(who, part.waitsFor)}</span> : (
            <AskClaude {...part} task="commit">
              Let {who} commit
            </AskClaude>
          )}
        </Line>
      )}
      {here.others.count > 0 ? (
        <Line>
          <p className={LINE_TEXT}>
            {here.others.by.join(" and ")} pushed {many(here.others.count, "commit")} that {here.others.count === 1 ? "is" : "are"} not in this chat yet.
            {(count > 0 || here.unsaved > 0) && ` There is new work here too, so ${who} puts both together.`}
          </p>
          <Button
            disabled={take.busy || !connected || working}
            onClick={() =>
              take.run(async (commandId) => {
                const { asked } = await client.request("pull.take", { threadId, repo, commandId });
                refresh();
                if (asked) toChat();
              })
            }
          >
            {take.busy ? "Getting them…" : count > 0 || here.unsaved > 0 ? `Let ${who} do it` : "Get them"}
          </Button>
          <ErrorText>{take.error}</ErrorText>
        </Line>
      ) : (
        push &&
        count > 0 && (
          <Line>
            <div className={LINE_TEXT}>
              <p>
                {many(count, "commit")} {count === 1 ? "is" : "are"} not on GitHub yet:
              </p>
              <ul className="text-quiet">
                {here.toPush.slice(0, 5).map((s, i) => (
                  <li key={i}>{visible(s)}</li>
                ))}
                {count > 5 && <li>and {count - 5} more</li>}
              </ul>
            </div>
            <Button
              disabled={send.busy || !connected}
              onClick={() => sendThem(false)}
            >
              {send.busy ? "Pushing…" : "Push"}
            </Button>
            <ErrorText>{send.error}</ErrorText>
            {own && <GoAlong own={own} repo={repo} send={() => sendThem(true)} onClose={() => setOwn(null)} />}
          </Line>
        )
      )}
      {!view.pull && here.conflict && (
        <Line>
          <p className={LINE_TEXT}>{view.base} changed the same lines meanwhile. It can be opened, but not merged before that is solved.{here.unsaved > 0 && " Commit the open changes first."}</p>
          <AskClaude {...part} task="main" disabled={working || here.unsaved > 0}>
            Let {who} fix it
          </AskClaude>
        </Line>
      )}
    </>
  );
}

function NewPull({ view, working, ...part }: Part & Waits & { view: PullView; working: boolean }) {
  const { client, threadId, repo, connected, refresh } = part;
  const [title, setTitle, forgetTitle] = useKept(`pull:${threadId}${repo && `:${repo}`}:title`, view.title);
  const [text, setText, forgetText] = useKept(`pull:${threadId}${repo && `:${repo}`}:text`, view.text);
  const [draft, setDraft] = useState(false);
  const [own, setOwn] = useState<string[] | null>(null);
  const make = useOnce();
  const { here } = view;
  const nothing = !here || here.commits === 0;
  const open = (sure: boolean) => {
    setOwn(null);
    make.run(async (commandId) => {
      const r = await client.request("pull.open", { threadId, repo, title, text, draft, commandId, sure });
      if ("own" in r) return setOwn(r.own);
      forgetTitle();
      forgetText();
      refresh();
    });
  };
  return (
    <section aria-label="New pull request" className="flex flex-col gap-3">
      <h2 className="text-base font-medium">Create a pull request</h2>
      <Differences {...part} view={view} working={working} push={false} />
      {here && nothing && here.unsaved === 0 && <p className="text-quiet">{view.earlier ? "There is nothing new to send since then." : `There is nothing to send yet: this branch has no commit that ${view.base} doesn't have.`}</p>}
      {!nothing && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!make.busy && connected) open(false);
          }}
        >
          <p className="text-sm text-quiet [overflow-wrap:anywhere]">
            {many(here.commits, "commit")} from {view.branch} into {view.base}
          </p>
          <label className="flex flex-col gap-1.5 text-sm text-quiet">
            Title
            <TextField
              value={title}
              maxLength={250}
              onChange={(e) => {
                setTitle(e.target.value);
                make.fresh();
              }}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm text-quiet">
            What changed and why
            <textarea
              value={text}
              rows={5}
              onChange={(e) => {
                setText(e.target.value);
                make.fresh();
              }}
              className="field field-sizing-content max-h-[50vh] min-h-[110px] resize-none"
            />
          </label>
          <WriteWords
            client={client}
            threadId={threadId}
            repo={repo}
            branch={view.branch!}
            base={view.base}
            connected={connected}
            now={{ title, text }}
            take={(w) => {
              setTitle(w.title);
              setText(w.text);
              make.fresh();
            }}
          />
          <label className="flex min-h-8 items-center gap-2.5 text-sm">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
            As a draft: nobody is asked to look at it yet
          </label>
          <ErrorText>{make.error}</ErrorText>
          <div>
            <Button look="main" type="submit" disabled={make.busy || !connected || title.trim() === "" || here.others.count > 0}>
              {make.busy ? "Creating…" : "Create pull request"}
            </Button>
          </div>
        </form>
      )}
      {own && <GoAlong own={own} repo={repo} send={() => open(true)} onClose={() => setOwn(null)} />}
    </section>
  );
}

function Open({ view, pull, working, early, ...part }: Part & Waits & { view: PullView; pull: Pull; working: boolean; early: string | null }) {
  const who = useWho();
  const stop = inTheWay(pull);
  return (
    <div className="flex flex-col gap-3">
      <MergeBar {...part} pull={pull} off={view.problem !== null} notes={[...(early === null ? [] : [early]), ...careful(view)]} />
      {stop?.task && (
        <Line>
          <p className={LINE_TEXT}>
            {stop.text}
            {(view.here?.unsaved ?? 0) > 0 && " Commit the open changes below first."}
          </p>
          <AskClaude {...part} task={stop.task} disabled={working || (view.here?.unsaved ?? 0) > 0}>
            Let {who} fix it
          </AskClaude>
        </Line>
      )}
      {pull.fork && <p className="text-sm text-quiet">Its branch is in somebody's copy of the repo, so it can't be changed from here.</p>}
      <Differences {...part} view={view} working={working} push />
    </div>
  );
}

function Merged({ client, threadId, connected, pull, here, waits, refresh }: Part & { pull: Pull; here: boolean; waits: readonly string[] }) {
  const away = useOnce();
  const [left, setLeft] = useState<string | null>(null);
  const now = useNow();
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="flex items-center gap-2 text-good">
        <Icon name="check" />
        Merged into {pull.base}
        {pull.mergedAt && <span className="text-sm text-quiet">{age(pull.mergedAt, now)}</span>}
      </p>
      {here && waits.length > 0 && <p className="text-sm text-quiet">The folder of this chat stays until {waits.join(" and ")} {waits.length === 1 ? "is" : "are"} merged too.</p>}
      {here && waits.length === 0 && (
        <Line>
          <p className={LINE_TEXT}>
            {left
              ? `The folder of this branch stays, because this is only there: ${left}.`
              : "The folder of this branch is still on this computer. It can go; the chat stays."}
          </p>
          <Button
            disabled={away.busy || !connected}
            onClick={() =>
              away.run(async () => {
                const r = await client.request("pull.putAway", { threadId });
                setLeft(r.gone ? null : leftText(r));
                refresh();
              })
            }
          >
            {away.busy ? "Removing…" : left ? "Try again" : "Remove the folder"}
          </Button>
          <ErrorText>{away.error}</ErrorText>
        </Line>
      )}
    </div>
  );
}

