import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ArtifactRow, ArtifactSpot, ArtifactVersion, ArtifactView } from "../../../../shared/protocol.ts";
import { artifactHref, endingOf, fileNameOf, type Held, KIND, sizeText, svgAddress } from "../../logic/artifacts.ts";
import { plainError } from "../../logic/errors.ts";
import { chatHref, HREF, newChatHref } from "../../logic/route.ts";
import { age } from "../../logic/sidebar.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";
import { Blank, Button, Dialog, ErrorText, IconButton, Link, Menu, type MenuItem, TextField } from "../bits.tsx";
import { useAction, useAnswer, useNow, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { useKept } from "../inbox/kept.ts";
import type { FrameHandle, Wrong } from "./ClosedFrame.tsx";
import { asFile, paint, pngOf, print, save, svgOf, type Taken, Told } from "./out.tsx";
import { Show } from "./Show.tsx";

const TextEditor = lazy(() => import("./Texts.tsx").then((m) => ({ default: m.TextEditor })));
const TwoTexts = lazy(() => import("./Texts.tsx").then((m) => ({ default: m.TwoTexts })));
const LOADING = <Blank title="Loading…" />;
const NO_FILES: Held[] = [];

export interface Place {
  /** The chat it is looked at from. Null = the page of all artifacts. */
  threadId: string | null;
  /** That chat has a folder to put files into. */
  hasFolder: boolean;
  /** Null = the newest. */
  version: number | null;
  setVersion: (version: number | null) => void;
  back: (() => void) | null;
  connected: boolean;
  /** After something was sent to Claude. */
  toChat: (threadId: string) => void;
  toChanges: ((threadId: string) => void) | null;
  /** Puts words into the next message of the chat. Null = it is not looked at from a chat. */
  say: ((words: string) => void) | null;
  /** Fills the whole window. */
  full?: boolean;
}

/** One artifact: to look at, compare, change, talk about and take along. */
export function Viewer({ client, id, place }: { client: WsClient; id: string; place: Place }) {
  const { version, back } = place;
  const view = useAnswer(client, "artifacts.get", { id, version }, ["artifacts"]);
  const data = view.data?.artifact.id === id && (version === null || view.data.version === version) ? view.data : null;
  if (view.error && !data) {
    return (
      <Blank title="This artifact can't be shown">
        <ErrorText>{view.error}</ErrorText>
        <Button onClick={view.refresh}>Try again</Button>
        {version !== null && <Button onClick={() => place.setVersion(null)}>Show the newest version</Button>}
        {back && <Button onClick={back}>All artifacts</Button>}
      </Blank>
    );
  }
  if (!data) return LOADING;
  if (data.artifact.deletedAt !== null) return <Deleted client={client} artifact={data.artifact} back={back} />;
  return <Loaded client={client} view={data} place={place} />;
}

function Deleted({ client, artifact, back }: { client: WsClient; artifact: ArtifactRow; back: (() => void) | null }) {
  const bring = useAction({ again: true });
  return (
    <Blank title={`“${artifact.title}” was deleted`}>
      <p className="text-quiet">It is kept for 30 days.</p>
      <Button look="main" disabled={bring.phase !== "ready"} onClick={() => void bring.run(() => client.request("artifacts.bringBack", { id: artifact.id }))}>
        Bring it back
      </Button>
      {back && <Button onClick={back}>All artifacts</Button>}
      <ErrorText>{bring.error}</ErrorText>
    </Blank>
  );
}

type Doing = "rename" | "delete" | "versions" | "repo" | null;

function Loaded({ client, view, place }: { client: WsClient; view: ArtifactView; place: Place }) {
  const who = useWho();
  const { artifact: a, text, versions } = view;
  const { connected, setVersion } = place;
  const newest = view.version === a.version;
  const names = view.files.map((f) => f.name).join("|");
  const [held, setHeld] = useState<{ key: string; files: Held[] } | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const fileKey = names === "" ? "" : `${a.id} ${view.version}`;
  useEffect(() => {
    if (fileKey === "") return;
    let gone = false;
    setFilesError(null);
    client.request("artifacts.files", { id: a.id, version: view.version }).then(
      ({ files }) => gone || setHeld({ key: fileKey, files }),
      (err: unknown) => gone || setFilesError(plainError(err)),
    );
    return () => {
      gone = true;
    };
  }, [client, fileKey]);
  const files = fileKey === "" ? NO_FILES : held?.key === fileKey ? held.files : null;

  const [draft, setDraft, forgetDraft] = useKept<{ text: string; base: number } | null>(`artifact:${a.id}:text`, null);
  const [doing, setDoing] = useState<Doing>(null);
  const [compare, setCompare] = useState<number | null>(null);
  const [marking, setMarking] = useState(false);
  const [talking, setTalking] = useState(false);
  const [spot, setSpot] = useState<ArtifactSpot | null>(null);
  // Kept with what it belongs to: a mistake can be told before this component's own effects run.
  const seen = `${a.id} ${view.version}`;
  const [mistakes, setMistakes] = useState<{ of: string; all: Wrong[] }>({ of: seen, all: [] });
  const wrong = mistakes.of === seen ? mistakes.all : [];
  const setWrong = (next: (all: Wrong[]) => Wrong[]) => setMistakes((m) => ({ of: seen, all: next(m.of === seen ? m.all : []) }));
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const frame = useRef<FrameHandle>(null);
  useEffect(() => {
    setSpot(null);
    setMarking(false);
  }, [view.version]);
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), 4000);
    return () => clearTimeout(timer);
  }, [said]);

  const talkIn = place.threadId ?? (a.chatGone ? null : a.threadId);
  const act = async (words: string | null, work: () => Promise<unknown>) => {
    setFailed(null);
    setSaid(null);
    try {
      await work();
      if (words) setSaid(words);
    } catch (err) {
      setFailed(err instanceof Told ? err.message : plainError(err));
    }
  };
  const taken: Taken = { client, artifact: a, version: view.version, text, files: files ?? NO_FILES };
  const isPage = a.kind === "page" || a.kind === "component";
  const out: MenuItem[] = [
    { text: `Save as ${endingOf(a).toUpperCase()}`, onPick: () => void act("Saved to your downloads.", async () => { const { name, blob } = await asFile(taken); save(name, blob); }) },
    ...(a.kind === "component" ? [{ text: "Save as HTML that works alone", onPick: () => void act("Saved to your downloads.", async () => { const { name, blob } = await asFile(taken, true); save(name, blob); }) }] : []),
    ...(a.kind === "diagram" ? [{ text: "Save as SVG", onPick: () => void act("Saved to your downloads.", async () => save(fileNameOf(a, "svg"), new Blob([await svgOf(taken)], { type: "image/svg+xml" }))) }] : []),
    ...(a.kind === "diagram" || a.kind === "picture" || isPage
      ? [
          {
            text: "Save as PNG",
            onPick: () =>
              void act("Saved to your downloads.", async () => {
                if (!isPage) return save(fileNameOf(a, "png"), await pngOf(await paint(svgAddress(await svgOf(taken)), { scale: 2 })));
                const data = await frame.current?.picture({ width: null, height: null, scale: 2 }).catch(() => null);
                if (!data) throw new Told("There is no picture of this page: it does not answer, or it is too big. Try to print it.");
                save(fileNameOf(a, "png"), await (await fetch(data)).blob());
              }),
          },
        ]
      : []),
    { text: "Print, or save as PDF", onPick: () => void act(null, () => print(taken)) },
    { text: a.kind === "table" ? "Copy the table" : a.kind === "code" || a.kind === "component" ? "Copy the code" : "Copy its text", onPick: () => void act("Copied.", () => navigator.clipboard.writeText(text)) },
    { text: "Put into the repo…", onPick: () => setDoing("repo") },
  ];
  const more: MenuItem[] = [
    ...(versions.length > 1 ? [{ text: "Versions", onPick: () => setDoing("versions") }] : []),
    { text: a.pinned ? "Unpin" : "Pin to the top", onPick: () => void act(null, () => client.request("artifacts.pin", { id: a.id, on: !a.pinned })) },
    { text: "Rename", onPick: () => setDoing("rename") },
    { text: "Delete", tone: "bad", onPick: () => setDoing("delete") },
  ];
  const v = versions.find((x) => x.n === view.version);
  const errors = wrong.filter((w) => w.kind !== "blocked");
  const blocked = wrong.length - errors.length;
  const editing = draft !== null && newest;

  if (compare !== null) return <Compare client={client} id={a.id} name={fileNameOf(a)} from={compare} to={view} close={() => setCompare(null)} />;
  if (editing) return <Editing key={a.id} client={client} artifact={a} draft={draft} setDraft={setDraft} connected={connected} close={() => { forgetDraft(); setDraft(null); }} saved={(words) => { forgetDraft(); setDraft(null); setVersion(null); setSaid(words); }} />;
  return (
    <section aria-label={a.title} className="@container flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-1.5 pr-2 pl-3.5">
        {place.back && <IconButton icon="back" label="All artifacts" className="-ml-2" onClick={place.back} />}
        <h2 className="min-w-[80%] flex-1 truncate text-base font-medium @md:min-w-28" title={a.title}>
          {a.title}
        </h2>
        <span className="hidden @md:inline-flex">
          <span className="shrink-0 text-xs text-quiet">{KIND[a.kind].words}</span>
        </span>
        {versions.length > 1 && (
          <Button look="quiet" className="px-2!" title="Look at the versions before" onClick={() => setDoing("versions")}>
            {newest ? `Version ${view.version}` : `Version ${view.version} of ${a.version}`}
          </Button>
        )}
        {newest && (
          <>
            <Button className="px-2.5!" aria-pressed={talking} onClick={() => { setTalking(!talking); setMarking(false); setSpot(null); }}>
              <Icon name="comment" size={14} />
              Comment
            </Button>
            <Button className="px-2.5!" onClick={() => setDraft({ text, base: view.version })}>
              Edit
            </Button>
          </>
        )}
        <span className="ml-auto inline-flex items-center">
          <Menu label="Save or copy" items={out} icon="arrowDown" className="size-8! pointer-coarse:size-10!" />
          {place.full ? (
            <Link href={artifactHref(a.id)} aria-label="Leave the full window" title="Leave the full window" className="inline-flex size-8 items-center justify-center rounded-md pointer-coarse:size-10 text-quiet hover:bg-raised hover:text-ink">
              <Icon name="close" />
            </Link>
          ) : (
            <a href={artifactHref(a.id, { full: true, version: place.version })} target="_blank" rel="noopener" aria-label="Open in a window of its own" title="Open in a window of its own" className="inline-flex size-8 items-center justify-center rounded-md pointer-coarse:size-10 text-quiet hover:bg-raised hover:text-ink">
              <Icon name="full" />
            </a>
          )}
          <Menu label={`More for ${a.title}`} items={more} className="size-8! pointer-coarse:size-10!" />
        </span>
      </header>
      {!newest && (
        <Bar tone="ask">
          <p className="min-w-40 flex-1">
            This is version {view.version}
            {v ? `, ${v.by === "user" ? "changed by you" : "by the agent"}` : ""}. The newest is version {a.version}.
          </p>
          <Button onClick={() => setCompare(view.version)}>
            Compare
          </Button>
          <GoBack client={client} id={a.id} version={view.version} connected={connected} done={() => { setVersion(null); setSaid(`Version ${view.version} is the newest again. Nothing in between was lost.`); }} />
          <Button look="main" onClick={() => setVersion(null)}>
            Show the newest
          </Button>
        </Bar>
      )}
      {v?.unfinished && (
        <Bar tone="ask">
          <p className="min-w-40 flex-1">The agent was stopped while it wrote this, so the end is missing.</p>
          {talkIn && newest && <Ask client={client} artifact={a} threadId={talkIn} connected={connected} toChat={place.toChat} text="You were stopped while you wrote this artifact. Read it and finish it.">{`Let ${who} finish it`}</Ask>}
        </Bar>
      )}
      {(v?.secrets ?? 0) > 0 && (
        <Bar tone="ask">
          <p>{v!.secrets === 1 ? "Something in it looked like a password or key. It was taken out." : `${v!.secrets} things in it looked like passwords or keys. They were taken out.`}</p>
        </Bar>
      )}
      {errors.length > 0 && (
        <Bar tone="bad">
          <p className="min-w-40 flex-1 [overflow-wrap:anywhere]">
            {a.kind === "component" ? (errors.length === 1 ? "This page has a mistake: " : `This page has ${errors.length} mistakes. The first: `) : a.kind !== "page" ? `This ${KIND[a.kind].words.toLowerCase()} has a mistake in it, so it can't be drawn: ` : errors.length === 1 ? "A script in this page has a mistake: " : `Scripts in this page have ${errors.length} mistakes. The first: `}
            <span className="font-mono text-xs">{errors[0]!.text}</span>
            {errors[0]!.line !== null && ` (line ${errors[0]!.line})`}
          </p>
          {talkIn && newest && <Ask client={client} artifact={a} threadId={talkIn} connected={connected} toChat={place.toChat} spot={{ what: "the place with the mistake", text: errors.slice(0, 5).map((e) => `${e.text}${e.line === null ? "" : ` (line ${e.line})`}`).join("\n") }} text={`This ${KIND[a.kind].words.toLowerCase()} has a mistake: see what the ${isPage ? "browser" : "app"} said below. Find out why, and fix it.`}>{`Let ${who} fix it`}</Ask>}
          <IconButton icon="close" label="Hide this" onClick={() => setWrong(() => [])} />
        </Bar>
      )}
      {errors.length === 0 && blocked > 0 && (
        <Bar tone="quiet">
          <p className="min-w-40 flex-1 [overflow-wrap:anywhere]">This page wanted something from outside, which it can't get: {wrong.find((w) => w.kind === "blocked")!.text}</p>
          {talkIn && newest && <Ask client={client} artifact={a} threadId={talkIn} connected={connected} toChat={place.toChat} spot={{ what: "the parts that could not be loaded", text: wrong.map((w) => w.text).slice(0, 5).join("\n") }} text="This page tries to load things from the internet, which is not possible. Put what it needs into the page itself.">{`Let ${who} fix it`}</Ask>}
          <IconButton icon="close" label="Hide this" onClick={() => setWrong(() => [])} />
        </Bar>
      )}
      {failed && (
        <Bar tone="bad">
          <p role="alert" className="flex-1">
            {failed}
          </p>
          <IconButton icon="close" label="Hide this" onClick={() => setFailed(null)} />
        </Bar>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {filesError ? (
          <Blank title="Its files could not be loaded">
            <ErrorText>{filesError}</ErrorText>
          </Blank>
        ) : files === null ? (
          LOADING
        ) : (
          <Show key={`${a.id} ${view.version}`} client={client} artifact={a} version={view.version} text={text} files={files} marking={marking} frame={frame} onSay={(words) => (place.say ? place.say(words) : setFailed("This button writes a message to the agent. Open the artifact in its chat to use it."))} onSpot={(s) => { if (!newest) return; setSpot(s); setMarking(false); setTalking(true); }} onUnmark={() => setMarking(false)} onWrong={(w) => setWrong((all) => (all.length < 20 && !all.some((x) => x.text === w.text && x.line === w.line) ? [...all, w] : all))} />
        )}
        {said !== null && (
          <p role="status" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-edge bg-float px-4 py-2 text-sm shadow-float">
            {said}
          </p>
        )}
      </div>
      {talking && newest && <Talk key={a.id} client={client} artifact={a} threadId={talkIn} connected={connected} spot={spot} clearSpot={() => setSpot(null)} marking={marking} setMarking={setMarking} close={() => { setTalking(false); setMarking(false); setSpot(null); }} toChat={place.toChat} />}
      {doing === "rename" && <Rename client={client} artifact={a} close={() => setDoing(null)} />}
      {doing === "delete" && <Delete client={client} artifact={a} close={() => setDoing(null)} />}
      {doing === "versions" && <Versions versions={versions} shown={view.version} close={() => setDoing(null)} pick={(n) => { setDoing(null); setVersion(n === a.version ? null : n); }} compare={(n) => { setDoing(null); setCompare(n); }} />}
      {doing === "repo" && files !== null && <PutIntoRepo taken={taken} threadId={place.threadId ?? (a.chatGone ? null : a.threadId)} hasFolder={place.threadId === null || place.hasFolder} close={() => setDoing(null)} toChanges={place.toChanges} />}
    </section>
  );
}

const BAR = { ask: "bg-ask/10", bad: "bg-bad/10", quiet: "bg-raised" };
const Bar = ({ tone, children }: { tone: keyof typeof BAR; children: ReactNode }) => <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-3.5 py-1.5 text-sm ${BAR[tone]}`}>{children}</div>;

function GoBack({ client, id, version, connected, done }: { client: WsClient; id: string; version: number; connected: boolean; done: () => void }) {
  const go = useOnce();
  return (
    <>
      <Button disabled={go.busy || !connected} onClick={() => go.run(async (commandId) => { await client.request("artifacts.goBack", { id, version, commandId }); done(); })}>
        Go back to it
      </Button>
      <ErrorText>{go.error}</ErrorText>
    </>
  );
}

function Ask({ client, artifact, threadId, connected, toChat, text, spot = null, children }: { client: WsClient; artifact: ArtifactRow; threadId: string; connected: boolean; toChat: (threadId: string) => void; text: string; spot?: ArtifactSpot | null; children: string }) {
  const ask = useOnce();
  return (
    <>
      <Button disabled={ask.busy || !connected} onClick={() => ask.run(async (commandId) => { await client.request("artifacts.comment", { threadId, id: artifact.id, version: artifact.version, spot, text, commandId }); toChat(threadId); })}>
        {ask.busy ? "Asking…" : children}
      </Button>
      <ErrorText>{ask.error}</ErrorText>
    </>
  );
}

const CAN_MARK = new Set(["component", "page", "document", "diagram", "picture", "table"]);

function Talk({ client, artifact: a, threadId, connected, spot, clearSpot, marking, setMarking, close, toChat }: { client: WsClient; artifact: ArtifactRow; /** Null = its chat is gone. */ threadId: string | null; connected: boolean; spot: ArtifactSpot | null; clearSpot: () => void; marking: boolean; setMarking: (on: boolean) => void; close: () => void; toChat: (threadId: string) => void }) {
  const who = useWho();
  const [text, setText, forget] = useKept(`artifact:${a.id}:comment`, "");
  const send = useOnce();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), [spot]);
  if (threadId === null) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3.5 py-3 text-sm">
        <p className="min-w-40 flex-1 text-quiet">The chat it was made in was deleted. Start a new chat and ask there to change “{a.title}”.</p>
        <Link href={a.projectId === null ? HREF.home : newChatHref(a.projectId)} className="text-accent underline">
          New chat
        </Link>
        <IconButton icon="close" label="Close" onClick={close} />
      </div>
    );
  }
  const go = () =>
    text.trim() !== "" &&
    send.run(async (commandId) => {
      await client.request("artifacts.comment", { threadId, id: a.id, version: a.version, spot, text, commandId });
      setText("");
      forget();
      close();
      toChat(threadId);
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      className="flex flex-col gap-2 border-t border-line bg-card px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {spot ? (
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-picked py-0.5 pr-1 pl-3">
            <span className="truncate">At {spot.what}</span>
            <IconButton icon="close" label="Not about this place" className="size-6!" onClick={clearSpot} />
          </span>
        ) : (
          <span className="text-quiet">{marking ? "Click the place it is about." : a.kind === "code" ? "Click a line number to mark a place." : "About all of it."}</span>
        )}
        {CAN_MARK.has(a.kind) && (
          <Button look="quiet" className="min-h-7! px-2! pointer-coarse:min-h-10!" aria-pressed={marking} onClick={() => setMarking(!marking)}>
            {marking ? "Stop marking" : spot ? "Mark another place" : "Mark a place"}
          </Button>
        )}
        <IconButton icon="close" label="Close" className="ml-auto size-7!" onClick={close} />
      </div>
      <div className="flex items-end gap-2">
        <textarea
          ref={field}
          aria-label="What should change"
          value={text}
          rows={2}
          onChange={(e) => {
            setText(e.target.value);
            send.fresh();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
            }
          }}
          placeholder="What should change?"
          className="max-h-40 min-h-9 min-w-0 flex-1 resize-none rounded-md border border-line bg-page px-3.5 py-2 [field-sizing:content] placeholder:text-quiet hover:border-edge"
        />
        <Button type="submit" look="main" className="min-h-9!" disabled={text.trim() === "" || send.busy || !connected}>
          {send.busy ? "Sending…" : `Send to ${who}`}
        </Button>
      </div>
      <ErrorText>{send.error}</ErrorText>
    </form>
  );
}

function Editing({ client, artifact: a, draft, setDraft, connected, close, saved }: { client: WsClient; artifact: ArtifactRow; draft: { text: string; base: number }; setDraft: (draft: { text: string; base: number }) => void; connected: boolean; close: () => void; saved: (words: string) => void }) {
  const send = useOnce();
  /** Somebody was faster: their text, to look at beside ours. */
  const [theirs, setTheirs] = useState<ArtifactView | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [first] = useState(draft.text);
  const before = useAnswer(client, "artifacts.get", { id: a.id, version: draft.base }, []);
  const changed = before.data !== null && before.data.text !== draft.text;
  const go = (over: boolean) =>
    send.run(async (commandId) => {
      const base = theirs && over ? theirs.version : draft.base;
      const r = await client.request("artifacts.save", { id: a.id, text: draft.text, base, over: false, commandId });
      if (r.state === "saved") return saved(r.secrets > 0 ? "Saved. Something that looked like a password or key was taken out." : "Saved as a new version.");
      setTheirs(await client.request("artifacts.get", { id: a.id, version: null }));
    });
  const change = (text: string) => {
    send.fresh();
    setDraft({ ...draft, text });
  };
  const who = theirs?.versions[0]?.by === "user" ? "You changed this in another window" : "The agent changed this";
  return (
    <section aria-label={`Change ${a.title}`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line py-1.5 pr-2.5 pl-3.5">
        <h2 className="min-w-28 flex-1 truncate font-medium">{a.title}</h2>
        <Button look="quiet" onClick={() => (changed ? setLeaving(true) : close())}>
          Cancel
        </Button>
        <Button look="main" disabled={send.busy || !connected || !changed} onClick={() => go(theirs !== null)}>
          {send.busy ? "Saving…" : theirs ? "Save mine as the newest" : "Save"}
        </Button>
      </header>
      {theirs ? (
        <Bar tone="ask">
          <p className="min-w-40 flex-1">{who} while you were writing here. Left is the new version, right is yours. Take over what you want on the right, then save. Both versions are kept.</p>
          <Button onClick={() => setLeaving(true)}>
            Drop mine
          </Button>
        </Bar>
      ) : (
        a.version > draft.base && (
          <Bar tone="quiet">
            <p>There is a newer version since you began. You see both when you save.</p>
          </Bar>
        )
      )}
      {send.error && (
        <Bar tone="bad">
          <ErrorText>{send.error}</ErrorText>
        </Bar>
      )}
      <Suspense fallback={LOADING}>{theirs ? <TwoTexts name={fileNameOf(a)} left={theirs.text} right={draft.text} words={[`Version ${theirs.version}, ${theirs.versions[0]?.by === "user" ? "by hand" : "by the agent"}`, "Yours"]} onChange={change} /> : <TextEditor name={fileNameOf(a)} first={first} onChange={change} onSave={() => changed && go(false)} />}</Suspense>
      {leaving && (
        <Dialog title="Throw away what you wrote?" onClose={() => setLeaving(false)}>
          <div className="flex flex-col gap-4 p-4">
            <p>Your changes to “{a.title}” are not saved. This can't be taken back.</p>
            <div className="flex gap-2">
              <Button look="main" onClick={close}>
                Throw away
              </Button>
              <Button onClick={() => setLeaving(false)}>Keep writing</Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Compare({ client, id, name, from, to, close }: { client: WsClient; id: string; name: string; from: number; to: ArtifactView; close: () => void }) {
  // The older one always stands on the left.
  const other = from === to.version ? to.artifact.version : from;
  const old = useAnswer(client, "artifacts.get", { id, version: other }, []);
  const [left, right] = old.data ? [old.data, to].sort((a, b) => a.version - b.version) : [null, null];
  return (
    <section aria-label="Compare" className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 items-center gap-2 border-b border-line py-1.5 pr-2.5 pl-3.5">
        <IconButton icon="back" label="Back" className="-ml-2" onClick={close} />
        <h2 className="min-w-0 flex-1 truncate font-medium">{to.artifact.title}</h2>
      </header>
      {old.error && (
        <div className="p-4">
          <ErrorText>{old.error}</ErrorText>
        </div>
      )}
      {left && right ? (
        <Suspense fallback={LOADING}>
          <TwoTexts name={name} left={left.text} right={right.text} words={[`Version ${left.version}`, `Version ${right.version}`]} />
        </Suspense>
      ) : (
        !old.error && LOADING
      )}
    </section>
  );
}

function Versions({ versions, shown, close, pick, compare }: { versions: ArtifactVersion[]; shown: number; close: () => void; pick: (n: number) => void; compare: (n: number) => void }) {
  const now = useNow();
  return (
    <Dialog title="Versions" onClose={close}>
      <ul className="max-h-[60vh] overflow-y-auto p-2">
        {versions.map((v) => (
          <li key={v.n} className={`flex items-center gap-2 rounded-md pr-2 ${v.n === shown ? "bg-picked" : "hover:bg-hover"}`}>
            <button type="button" aria-current={v.n === shown ? "true" : undefined} onClick={() => pick(v.n)} className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 px-3 text-left">
              <span className="w-6 shrink-0 text-right font-medium tabular-nums">{v.n}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{v.note}</span>
                <span className="text-xs text-quiet">
                  {v.by === "user" ? "You" : "The agent"} · {age(v.at, now)} · {sizeText(v.size)}
                </span>
              </span>
            </button>
            {v.n !== shown && (
              <Button look="quiet" className="px-2!" onClick={() => compare(v.n)}>
                Compare
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export function Rename({ client, artifact, close }: { client: WsClient; artifact: ArtifactRow; close: () => void }) {
  const [title, setTitle] = useState(artifact.title);
  const go = useAction({ again: true });
  return (
    <Dialog title="Rename" onClose={close}>
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void go.run(async () => {
            await client.request("artifacts.rename", { id: artifact.id, title });
            close();
          });
        }}
      >
        <TextField autoFocus aria-label="Name" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        <ErrorText>{go.error}</ErrorText>
        <div>
          <Button type="submit" look="main" disabled={title.trim() === "" || go.phase !== "ready"}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Delete({ client, artifact, close }: { client: WsClient; artifact: ArtifactRow; close: () => void }) {
  return (
    <Confirm title={`Delete “${artifact.title}”?`} yes="Delete" work={() => client.request("artifacts.remove", { id: artifact.id })} onClose={close}>
      All of its versions go. You can bring it back for 30 days, under “Deleted” on the Artifacts page.
    </Confirm>
  );
}

const base64 = async (blob: Blob): Promise<string> => {
  const address = await new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
  return address.slice(address.indexOf(",") + 1);
};

/** A new file in the chat's own copy of the repo. It never goes on top of one that is there. */
function PutIntoRepo({ taken, threadId, hasFolder, close, toChanges }: { taken: Taken; threadId: string | null; hasFolder: boolean; close: () => void; toChanges: ((threadId: string) => void) | null }) {
  const { client, artifact: a, files, text } = taken;
  const [path, setPath] = useState(`docs/${fileNameOf(a, a.kind === "component" ? "html" : undefined)}`);
  const [done, setDone] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = useAction({ again: true });
  // Pictures of a document stand beside it; a page has them inside.
  const beside = useMemo(() => (a.kind === "document" ? files.filter((f) => text.includes(`files/${f.name}`) || text.includes(`files/${encodeURI(f.name)}`)) : []), [a.kind, files, text]);
  if (threadId === null || !hasFolder) {
    return (
      <Dialog title="Put into the repo" onClose={close}>
        <p className="p-4">{threadId === null ? "The chat it was made in was deleted, so there is no branch to put it on. Save it to your downloads instead, with “Save or copy”." : "This chat has no folder on this computer yet. Send a message first, then it gets one."}</p>
      </Dialog>
    );
  }
  return (
    <Dialog title="Put into the repo" onClose={close}>
      {done ? (
        <div className="flex flex-col gap-3 p-4">
          <p>
            It is in the chat's branch now, as <span className="font-mono text-sm [overflow-wrap:anywhere]">{done[0]}</span>
            {done.length > 1 ? `, with ${done.length - 1} ${done.length === 2 ? "file" : "files"} beside it` : ""}. It shows under Changes and is not committed yet.
          </p>
          <div className="flex gap-2">
            {toChanges ? (
              <Button look="main" onClick={() => toChanges(threadId)}>
                Show the changes
              </Button>
            ) : (
              <Link href={`${chatHref(threadId)}?tab=changes`} className="text-accent underline">
                Show the changes
              </Link>
            )}
            <Button onClick={close}>Close</Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void go.run(async () => {
              setError(null);
              const at = path.trim().replace(/^\/+/, "");
              if (at === "" || at.endsWith("/") || at.split("/").includes("..")) return setError("Pick a place inside the repo, with a file name, like docs/notes.md.");
              const folder = at.includes("/") ? at.slice(0, at.lastIndexOf("/") + 1) : "";
              const made: string[] = [];
              try {
                await client.request("artifacts.toRepo", { threadId, path: at, data: await base64((await asFile(taken, a.kind === "component" && /\.html?$/i.test(at))).blob) });
                made.push(at);
                for (const f of beside) {
                  await client.request("artifacts.toRepo", { threadId, path: `${folder}files/${f.name}`, data: f.data });
                  made.push(f.name);
                }
                setDone(made);
              } catch (err) {
                const why = err instanceof Told ? err.message : plainError(err);
                setError(made.length === 0 ? why : `The text is in ${at}, but not all of its files are: ${why}`);
              }
            });
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-sm text-quiet">Where in the repo</span>
            <TextField autoFocus value={path} onChange={(e) => setPath(e.target.value)} className="font-mono text-sm" />
          </label>
          <p className="text-sm text-quiet">
            As a new file on the branch of {a.threadId === threadId && a.chat ? `“${a.chat}”` : "this chat"}. Nothing that is there is overwritten.
            {a.kind === "component" && " As .html it is a page that works alone; as .jsx it is its code, which needs the parts of this app."}
            {beside.length > 0 && ` Its ${beside.length === 1 ? "file goes" : `${beside.length} files go`} into a folder “files” beside it.`}
          </p>
          <ErrorText>{error}</ErrorText>
          <div>
            <Button type="submit" look="main" disabled={path.trim() === "" || path.trim().endsWith("/") || go.phase !== "ready"}>
              {go.phase === "ready" ? "Put it there" : "One moment…"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
