import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ArtifactRow, ArtifactWriting } from "../../../../shared/protocol.ts";
import { type Grown, grown, KIND, lastPart, sizeText } from "../../logic/artifacts.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import type { ChatView } from "../../logic/route.ts";
import { HREF } from "../../logic/route.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Blank, Button, ErrorText, Link, Menu } from "../bits.tsx";
import { useAnswer, useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { WRITING } from "./Card.tsx";
import { Document } from "./Document.tsx";
import { KindMark, Small } from "./Small.tsx";
import { Table } from "./Table.tsx";
import { Viewer } from "./Viewer.tsx";

/** What can be asked for with a click: its first words go into the message, and the user says the rest. */
const STARTS = [
  { text: "A tool I can use", words: "Build a small tool as an artifact that " },
  { text: "A prototype to click through", words: "Build a prototype as an artifact that I can click through, of " },
  { text: "A dashboard", words: "Build a dashboard as an artifact about " },
  { text: "Slides", words: "Make slides as an artifact about " },
  { text: "An explanation I can play with", words: "Explain as an artifact I can try things in, how " },
  { text: "A drawing or design", words: "Draw as an artifact how " },
];

/** What was made in a chat, beside it. */
export function ArtifactsPanel({ client, data, connected, place, show, draft, toChat }: { client: WsClient; data: ThreadData; connected: boolean; place: ChatView; show: (patch: Partial<ChatView>) => void; /** The next message of this chat. */ draft: ChatDraft; toChat: () => void }) {
  const { id: threadId, worktreePath } = data.thread;
  const list = useAnswer(client, "artifacts.list", { threadId, deleted: false }, ["artifacts"]);
  const writing = useAnswer(client, "artifacts.writing", { threadId }, ["writing"]).data?.writing;
  const all = list.data?.artifacts;
  const following = place.artifact === WRITING;
  const last = all?.reduce<ArtifactRow | null>((best, a) => (best === null || a.updatedAt > best.updatedAt ? a : best), null);
  /** What was made last before this one. */
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (following && writing?.length && before.current === null) before.current = last?.updatedAt ?? "";
  }, [following, writing, last]);
  // It is written: the next one that is there is the one. None comes when Claude was stopped, or the call went wrong.
  const written = following && writing?.length === 0 && last !== undefined;
  const made = written && last !== null && (before.current === null || last.updatedAt > before.current) ? last.id : null;
  useEffect(() => {
    if (!written) return;
    const go = () => {
      before.current = null;
      show({ artifact: made, version: null });
    };
    if (made !== null) return go();
    const timer = setTimeout(go, 4000);
    return () => clearTimeout(timer);
  }, [written, made]);
  const begin = (words: string) => {
    const now = draft.getState().text.trimEnd();
    draft.change({ text: now === "" ? words : `${now}\n\n${words}` });
    toChat();
    // After the chat has come into view and the words are in it.
    setTimeout(() => {
      const field = document.querySelector<HTMLTextAreaElement>("textarea[aria-label=Message]");
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }, 60);
  };
  if (following) return writing?.[0] ? <Growing key={writing[0].callId} client={client} threadId={threadId} writing={writing[0]} back={() => show({ artifact: null })} /> : <Blank title="Loading…" />;
  if (place.artifact !== null) {
    return (
      <Viewer
        key={place.artifact}
        client={client}
        id={place.artifact}
        place={{ threadId, hasFolder: worktreePath !== null, version: place.version, setVersion: (version) => show({ version }), back: () => show({ artifact: null, version: null }), connected, toChat, say: begin, toChanges: () => show({ tab: "changes" }) }}
      />
    );
  }
  if (!all) return <Blank title={list.error ? "The artifacts could not be loaded" : "Loading…"}>{list.error && <><ErrorText>{list.error}</ErrorText><Button onClick={list.refresh}>Try again</Button></>}</Blank>;
  if (all.length === 0 && !writing?.length) {
    return (
      <Blank title="Nothing made yet">
        <p className="text-quiet">Anything you want to see, try or use can be made here: a tool, a prototype, a game, a report, a drawing. Say in the chat what it should do, or begin with one of these.</p>
        <div className="flex max-w-md flex-wrap justify-center gap-2">
          {STARTS.map((b) => (
            <Button key={b.text} onClick={() => begin(b.words)}>
              {b.text}
            </Button>
          ))}
        </div>
        <Link href={HREF.artifacts} className="text-accent underline">
          All artifacts
        </Link>
      </Blank>
    );
  }
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto p-3.5">
      <div className="flex justify-end pb-3">
        <Menu label="Make a new one" className="w-auto! gap-1.5 border border-line px-2.5 text-sm text-ink!" items={STARTS.map((b) => ({ text: b.text, onPick: () => begin(b.words) }))}>
          <Icon name="plus" size={14} />
          New
        </Menu>
      </div>
      <ul className="grid grid-cols-1 gap-3 @lg:grid-cols-2">
        {writing?.map((w) => (
          <li key={w.callId}>
            <button type="button" onClick={() => show({ artifact: WRITING })} className="flex size-full min-h-[92px] items-center gap-3 rounded-lg border border-line bg-card px-3.5 text-left hover:border-edge">
              <KindMark kind={w.kind} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{w.title}</span>
                <span className="text-sm text-good">It is being written</span>
              </span>
            </button>
          </li>
        ))}
        {all.map((a) => (
          <li key={a.id}>
            <Row client={client} artifact={a} open={() => show({ artifact: a.id, version: null })} />
          </li>
        ))}
      </ul>
      <p className="pt-4 text-center text-sm">
        <Link href={HREF.artifacts} className="text-quiet underline hover:text-ink">
          All artifacts, of every chat
        </Link>
      </p>
    </div>
  );
}

function Row({ client, artifact: a, open }: { client: WsClient; artifact: ArtifactRow; open: () => void }) {
  const now = useNow();
  return (
    <button type="button" onClick={open} className="flex w-full flex-col overflow-hidden rounded-lg border border-line bg-card text-left hover:border-edge">
      <span className="relative block aspect-[16/9] w-full border-b border-line">
        <Small client={client} artifact={a} />
      </span>
      <span className="flex w-full items-center gap-2 px-3 py-2.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{a.title}</span>
          <span className="block truncate text-xs text-quiet">
            {a.version > 1 && `Version ${a.version}, `}
            {age(a.updatedAt, now)}
          </span>
        </span>
        <span className="shrink-0 text-xs text-quiet">{KIND[a.kind].words}</span>
      </span>
    </button>
  );
}

/** Only the end of a very long one: it is still being written. */
const MOST = 60_000;
const NO_FILES: never[] = [];

/** It grows while Claude writes. Pages and drawings show as text until they are whole: half of a script does not run. */
function Growing({ client, threadId, writing: w, back }: { client: WsClient; threadId: string; writing: ArtifactWriting; back: () => void }) {
  const text = useGrown(client, threadId, w);
  const area = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && area.current) area.current.scrollTop = area.current.scrollHeight;
  }, [text]);
  return (
    <section aria-label={w.title} className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 items-center gap-2.5 border-b border-line px-3.5 py-1.5">
        <KindMark kind={w.kind} />
        <h2 className="min-w-0 flex-1 truncate text-base font-medium">{w.title}</h2>
        <span className="inline-flex shrink-0 items-center gap-2 text-sm text-good">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-good" />
          Writing, {sizeText(w.size)}
        </span>
        <Button look="quiet" className="px-2!" onClick={back}>
          All of this chat
        </Button>
      </header>
      {w.kind === "table" ? (
        <Table text={text} marking={false} onSpot={() => {}} />
      ) : (
        <div
          ref={area}
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-5"
        >
          {w.kind === "document" ? <Document client={client} text={lastPart(text, MOST)} files={NO_FILES} growing whole /> : <pre className="font-mono text-sm leading-relaxed whitespace-pre-wrap text-quiet [overflow-wrap:anywhere]">{text.slice(-MOST)}</pre>}
        </div>
      )}
    </section>
  );
}

/** Its text so far. Each time only what is new is asked for, one question after the other. */
function useGrown(client: WsClient, threadId: string, { callId, size }: ArtifactWriting): string {
  const [text, setText] = useState("");
  const have = useRef<Grown>({ turn: 0, text: "" });
  const asks = useRef({ running: false, again: false, gone: false });
  useEffect(() => {
    const now = asks.current;
    now.gone = false;
    now.again = true;
    if (!now.running) {
      now.running = true;
      void (async () => {
        while (now.again && !now.gone) {
          now.again = false;
          // Without an answer the next change asks again.
          const more = await client.request("artifacts.writingText", { threadId, callId, turn: have.current.turn, from: have.current.text.length }).then((r) => r.more, () => null);
          if (more && !now.gone) setText((have.current = grown(have.current, more)).text);
        }
        now.running = false;
      })();
    }
  }, [client, threadId, callId, size]);
  useEffect(() => () => void (asks.current.gone = true), []);
  return text;
}
