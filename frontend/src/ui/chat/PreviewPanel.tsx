import { useCallback, useEffect, useRef, useState } from "react";
import { type Picked, pagePath, pickedText } from "../../../../shared/pageComment.ts";
import { idOf, idsOf, setOf } from "../../../../shared/previewSet.ts";
import type { PreviewCommand, PreviewOffer, PreviewPart, PreviewSide, PreviewView, PythonChoice } from "../../../../shared/work.ts";
import { isAbout } from "../../logic/asking.ts";
import { beside, errorIn, type FromPage, pageAddress, portOf, readFromPage } from "../../logic/preview.ts";
import { onDevice } from "../../logic/devices.ts";
import type { ChatView } from "../../logic/route.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { Blank, Bones, Button, ErrorText, Exact, IconButton, Menu, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { SetupDialog } from "../SetupDialog.tsx";
import { useAction, useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { NoFolder } from "./Changes.tsx";

const PHONE = 390;
const SEEN_MS = 60_000;

interface Props {
  client: WsClient;
  data: ThreadData;
  connected: boolean;
  place: ChatView;
  show: (patch: Partial<ChatView>) => void;
  /** The chat comes into view where only one of both fits. */
  toChat: () => void;
  /** Escape was pressed in the page while it fills the window. */
  leaveFull: () => void;
  /** One of the programs (null = the page) in a terminal below: run at once, or only typed. Null = no terminal here. */
  terminal: ((part: string | null, run: boolean) => Promise<void>) | null;
}

/** The repo's own page, live, as it is now and as it was before. */
export function PreviewPanel(props: Props) {
  const { client, data, connected, place } = props;
  const { thread } = data;
  const threadId = thread.id;
  const { data: view, error } = useAnswer(client, "preview.get", { threadId }, ["preview", "files"]);
  const [setting, setSetting] = useState(false);
  const start = useAction({ again: true });
  const { run } = start;
  const side = place.before ? "before" : "now";
  const go = useCallback((which: "now" | "before", install = false) => run(() => client.request("preview.start", { threadId, side: which, install })), [client, run, threadId]);

  // Once the user has said how, it is there without another click. Not after Stop.
  const canStart = connected && thread.archivedAt === null && !setting && view?.folder === "ready" && !view.stopped && view.auto && view[side].state === "off" && (side === "now" || view.beforeIs !== null);
  const tried = useRef("");
  useEffect(() => {
    const key = `${threadId}:${side}:${view?.command?.command}:${view?.command?.entry}:${view?.command?.folder}:${view?.command?.port}`;
    if (!canStart || tried.current === key) return;
    tried.current = key;
    void go(side);
  }, [canStart, go, side, threadId, view?.command]);
  const runs = view !== null && (view.now.state !== "off" || view.before.state !== "off");
  if (view?.[side].state === "ready") tried.current = "";
  useEffect(() => {
    if (!runs || !connected) return;
    const say = () => document.visibilityState === "visible" && void client.request("preview.seen", { threadId }).catch(() => {});
    const timer = setInterval(say, SEEN_MS);
    return () => clearInterval(timer);
  }, [client, connected, runs, threadId]);

  if (!view) return error ? <Blank title="The preview could not be loaded"><ErrorText>{error}</ErrorText></Blank> : <div className="min-h-0 flex-1 px-5 py-4"><Bones /></div>;
  if (view.folder !== "ready") return <NoFolder state={view.folder} />;
  if (thread.archivedAt !== null) return <Blank title="This chat is archived"><p className="text-quiet">Bring it back below the messages to see its page.</p></Blank>;
  if (view.command === null || setting)
    return (
      <HowToStart
        // With another setup other starts are found: the best one is picked anew.
        key={view.setup?.from ?? ""}
        client={client}
        threadId={threadId}
        view={view}
        connected={connected}
        onDone={(install) => {
          setSetting(false);
          tried.current = "";
          void go("now", install);
        }}
        onCancel={view.command === null ? undefined : () => setSetting(false)}
      />
    );
  if (view.asks !== null && view[side].state === "off") return <PickPython {...{ client, threadId, connected }} asks={view.asks} change={() => setSetting(true)} onDone={() => void go(side)} />;
  return <Live key={threadId} {...props} view={view} side={side} start={(install) => void go(side, install)} startError={start.error} change={() => setSetting(true)} />;
}

const words = (o: PreviewOffer) => (o.kind === "app" && o.command.command === "" ? "Show the files as they are" : o.name);
const keyOf = (c: PreviewCommand) => `${c.entry ?? ""}\n${c.folder}\n${c.command}\n${c.port ?? ""}`;
/** What stands small under a name: what is in it, or the command and where. */
const noteOf = (o: PreviewOffer) => (o.step !== null ? [`first “${o.step}”`, ...o.programs.map((p) => p.name)].join(", then ") : o.programs.length > 1 ? o.programs.map((p) => p.name).join(", ") : [o.programs[0]?.command, o.command.folder || o.programs[0]?.folder ? `in ${o.command.folder || o.programs[0]!.folder}` : null].filter(Boolean).join(", ") || null);
/** It is started outside of the app and only shown here. */
const isElsewhere = (c: PreviewCommand | null) => c !== null && c.command === "" && c.port !== null && c.entry === undefined;

function HowToStart({ client, threadId, view, connected, onDone, onCancel }: { client: WsClient; threadId: string; view: PreviewView; connected: boolean; onDone: (install: boolean) => void; onCancel: (() => void) | undefined }) {
  const who = useWho();
  const first = view.command ?? (view.hasPage ? view.offers[0]?.command : undefined) ?? { command: "", folder: "", port: null, withFiles: true };
  const before = idsOf(first.entry) ?? [];
  const main = view.offers.find((o) => o.id === before[0]);
  const [now, setNow] = useState<PreviewCommand>(before.length === 0 ? first : (main ? { ...main.command, withFiles: first.withFiles } : (view.offers[0]?.command ?? { command: "", folder: "", port: null, withFiles: true })));
  const [also, setAlso] = useState<readonly string[]>(before.slice(1));
  const known = view.offers.find((o) => keyOf(o.command) === keyOf(now));
  const [own, setOwn] = useState(known === undefined);
  const save = useAction({ again: true });
  const [asking, setAsking] = useState(false);
  const [port, setPort] = useState(first.port === null ? "" : String(first.port));
  const wanted = portOf(own ? port : "");
  // What is typed by hand with a port of its own stands alone.
  const more = own ? (now.command.trim() !== "" && port.trim() === "" ? beside(view.offers, [{ name: "", folder: now.folder }]) : []) : known && known.programs.length > 0 ? beside(view.offers, known.programs) : [];
  const ticked = more.filter((o) => also.includes(o.id));
  const needs = [...(own ? [] : (known?.programs ?? [])), ...ticked.flatMap((o) => o.programs)].flatMap((p) => p.needs ?? []).filter((n, i, all) => all.findIndex((o) => o.text === n.text) === i);
  const isEmpty = own && now.command.trim() === "" && port.trim() === "";
  return (
    <>
    {asking && view.setup && <SetupDialog client={client} projectId={view.setup.projectId} name={view.setup.own.split("/").at(-1)!} onClose={() => setAsking(false)} />}
    <form
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (isEmpty || !connected || "problem" in wanted) return;
        void save.run(async () => {
          const one = { ...now, command: now.command.trim(), port: own ? wanted.port : now.port };
          await client.request("preview.command", { threadId, command: ticked.length === 0 ? one : { command: "", folder: "", port: null, withFiles: now.withFiles, entry: setOf([idOf(one), ...ticked.map((o) => o.id)]) } });
          onDone(needs.length > 0);
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-medium">{view.hasPage ? `See the page while ${who} works on it` : "No page was found in this repo"}</h2>
        <p className="text-quiet">{view.hasPage ? "It is started on this computer, from this chat's files. You say once for this repo how." : "If it has one, say how it is started. A page that is made later is found by itself."}</p>
      </div>
      {view.aside.length > 0 && (
        <div className="flex flex-col gap-1 text-sm text-quiet">
          {view.aside.map((a) => (
            <p key={a} className="[overflow-wrap:anywhere]">{a}</p>
          ))}
        </div>
      )}
      {view.setup && (
        <p className="text-sm text-quiet [overflow-wrap:anywhere]">
          {view.setup.from === null ? "Something missing, like the .env or your VS Code launch file?" : <>Set up as in <span className="font-mono text-xs">{view.setup.from}</span>.</>}{" "}
          <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => setAsking(true)}>{view.setup.from === null ? "Say where the project is set up" : "Change"}</button>
        </p>
      )}
      {view.offers.length > 0 && (
        <label className="flex flex-col gap-1.5 text-sm">
          Start it with
          <Select
            value={own ? "own" : keyOf(now)}
            options={[...view.offers.map((o) => ({ value: keyOf(o.command), label: words(o), note: noteOf(o) })), { value: "own", label: "Something else" }]}
            onPick={(v) => {
              const picked = view.offers.find((o) => keyOf(o.command) === v)?.command;
              setOwn(picked === undefined);
              // Ticked for the one before.
              setAlso([]);
              setNow({ ...(picked ?? { command: "", folder: now.folder, port: null }), withFiles: now.withFiles });
            }}
          />
        </label>
      )}
      {!own && known && known.programs.length > 0 && <Programs offer={known} />}
      {!own && known?.without.map((w) => <p key={w} className="text-sm text-quiet [overflow-wrap:anywhere]">{w}</p>)}
      {!own && (known?.step || ticked.some((o) => o.step)) && <p className="text-sm text-quiet">First runs “{known?.step ?? ticked.find((o) => o.step)?.step}”, as in VS Code. It can reach out of this computer, like webhooks and tunnels, and may end what uses the same ports. So this never starts by itself, only when you press Start. It runs until you stop it.</p>}
      {more.length > 0 && (
        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="pb-1.5">Start together with it</legend>
          <div className="flex max-h-60 flex-col overflow-y-auto rounded-lg border border-line bg-card px-3 py-1">
            {more.map((o) => (
              <label key={o.id} className="flex items-start gap-2.5 py-1.5">
                <input type="checkbox" checked={also.includes(o.id)} onChange={(e) => setAlso(e.target.checked ? [...also, o.id] : also.filter((x) => x !== o.id))} className="mt-1" />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {o.name}
                  <span className="block font-mono text-xs text-quiet">{noteOf(o)}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {needs.map((n) => (
        <p key={n.text} className="text-sm [overflow-wrap:anywhere]">
          {n.text}
          {n.command !== "" && <span className="mt-1 block font-mono text-xs text-quiet">{n.command}</span>}
        </p>
      ))}
      {view.pythons.map((p) => (
        <label key={p.folder} className="flex flex-col gap-1.5 text-sm">
          Python for {p.folder === "" ? "the top folder" : p.folder}
          <Select
            value={p.picked}
            options={[...p.choices.map((c) => ({ value: c.id, label: c.name, note: c.folder || null })), { value: "ask", label: "Ask me again" }]}
            onPick={(v) => void save.run(async () => void (await client.request("preview.python", { threadId, folder: p.folder, choice: v === "ask" ? null : v })))}
          />
        </label>
      ))}
      {own && (
        <>
          <label className="flex flex-col gap-1.5 text-sm">
            Command
            <TextField autoFocus={onCancel !== undefined} value={now.command} spellCheck={false} placeholder="npm run dev" onChange={(e) => setNow({ ...now, command: e.target.value })} className="font-mono text-sm" />
            <span className="text-xs text-quiet">Leave it empty if you start the page yourself; then write its port below.</span>
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            In this folder of the repo
            <TextField value={now.folder} spellCheck={false} placeholder="The top folder" onChange={(e) => setNow({ ...now, folder: e.target.value })} className="font-mono text-sm" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            Port or address on this computer
            <TextField value={port} spellCheck={false} placeholder="A free one is picked" onChange={(e) => setPort(e.target.value)} className="font-mono text-sm" />
            <span className="text-xs text-quiet">Only needed when it is always the same, like 3000 or localhost:3000. If the command has to be told a free one, write {"{port}"} there.</span>
          </label>
          {"problem" in wanted && <ErrorText>{wanted.problem}</ErrorText>}
        </>
      )}
      {view.files.length > 0 && (
        <label className="flex items-start gap-2.5">
          <input type="checkbox" checked={now.withFiles} onChange={(e) => setNow({ ...now, withFiles: e.target.checked })} className="mt-1" />
          <span>
            Take the settings files along
            <span className="block text-sm text-quiet [overflow-wrap:anywhere]">
              {view.files.join(", ")}. The page often needs them. They stay on this computer.
            </span>
          </span>
        </label>
      )}
      <ErrorText>{save.error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look="main" disabled={isEmpty || "problem" in wanted || save.phase !== "ready" || !connected}>
          {needs.some((n) => n.command !== "") ? "Install and start" : "Start"}
        </Button>
        {onCancel && (
          <Button look="quiet" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
    </>
  );
}

/** The parts of what was picked, each with where it is and what it runs with. */
function Programs({ offer }: { offer: PreviewOffer }) {
  return (
    <ul className="flex flex-col rounded-lg border border-line bg-card text-sm" aria-label="What is started">
      {offer.programs.map((p, i) => (
        <li key={i} className="flex flex-col gap-0.5 border-line px-3 py-2 not-first:border-t">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{p.name}</span>
            {p.folder !== "" && p.folder !== p.name && <span className="text-quiet">{p.folder}</span>}
            {p.page && <span className="text-quiet">has a page</span>}
          </span>
          <span className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{p.command}</span>
          {p.uses !== null && <span className="text-xs text-quiet">with the packages in {p.uses}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Several Pythons in the folder and none is the nearest: asked once. */
function PickPython({ client, threadId, connected, asks, change, onDone }: { client: WsClient; threadId: string; connected: boolean; asks: { folder: string; choices: PythonChoice[] }; change: () => void; onDone: () => void }) {
  const save = useAction({ again: true });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-medium">Which Python should {asks.folder === "" ? "the top folder" : asks.folder} use?</h2>
        <p className="text-quiet">There are several here, and none belongs to this folder. You are asked once. You can change it later under “Change how it starts”.</p>
      </div>
      <div className="flex flex-col items-start gap-2">
        {asks.choices.map((c) => (
          <Button
            key={c.id}
            disabled={!connected || save.phase !== "ready"}
            className="w-full max-w-md justify-start text-left"
            onClick={() =>
              void save.run(async () => {
                await client.request("preview.python", { threadId, folder: asks.folder, choice: c.id });
                onDone();
              })
            }
          >
            <span className="min-w-0">
              {c.name}
              {c.folder !== "" && <span className="ml-2 font-normal text-quiet">{c.folder}</span>}
            </span>
          </Button>
        ))}
      </div>
      <ErrorText>{save.error}</ErrorText>
      <Button look="quiet" className="self-start" onClick={change}>
        Change how it starts
      </Button>
    </div>
  );
}

const TOGGLE = "min-h-8 rounded-md px-2.5 text-sm disabled:opacity-50";
const toggled = (on: boolean) => `${TOGGLE} ${on ? "bg-picked" : "text-quiet enabled:hover:text-ink"}`;

function Live({ client, data, connected, place, show, toChat, leaveFull, terminal, view, side, start, startError, change }: Props & { view: PreviewView; side: "now" | "before"; start: (install?: boolean) => void; startError: string | null; change: () => void }) {
  const who = useWho();
  const { thread } = data;
  const threadId = thread.id;
  const [pickedPart, setPickedPart] = useState<string | null>(null);
  const { parts } = view[side];
  const several = parts.length > 1;
  const part = several ? (parts.find((p) => p.id === pickedPart) ?? parts.find((p) => p.id === "step" && p.state === "running") ?? parts[0]!) : null;
  const now = part === null ? view[side] : ofPart(view[side], part);
  const [read, setRead] = useState<readonly string[]>([]);
  const [said, setSaid] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<{ text: string; broke: boolean } | null>(null);
  const [outside, setOutside] = useState<string | null>(null);
  const [silent, setSilent] = useState<string | null>(null);
  const [strange, setStrange] = useState(false);
  const stop = useAction({ again: true });
  const step = useAction({ again: true });
  const one = useAction({ again: true });
  const fix = useOnce();
  const frames = useRef<Record<"now" | "before", FrameHandle | null>>({ now: null, before: null });
  const tell = (m: object) => frames.current[side]?.tell(m);
  const at = place.url ?? "/";
  const [typed, setTyped] = useState<string | null>(null);
  const fresh = () => {
    setError(null);
    setSilent(null);
    setPicked(null);
    setPicking(false);
    setOutside(null);
  };
  const hear = (m: FromPage) => {
    setStrange(false);
    switch (m.what) {
      case "here":
        if (m.first) fresh();
        if (m.path !== at) show({ url: m.path === "/" ? null : m.path });
        return;
      case "error":
        return setError({ text: m.text, broke: true });
      case "silent":
        return setSilent(m.text);
      case "console":
        return setError((e) => (e?.broke ? e : { text: m.text, broke: false }));
      case "picked":
        setPicking(false);
        return setPicked({ name: m.name, about: m.about });
      case "picking":
        return setPicking(true);
      case "left":
        setPicking(false);
        return setPicked(null);
      case "outside":
        return setOutside(m.url);
      case "escape":
        return leaveFull();
    }
  };
  const clear = () => {
    setPicked(null);
    setPicking(false);
    tell({ do: "clear" });
  };
  const pick = () => {
    if (picking || picked) return clear();
    tell({ do: "pick", on: true });
    frames.current[side]?.focus();
  };
  const askFix = (what: string, words: string) =>
    fix.run(async (commandId) => {
      await client.request("thread.send", { commandId, threadId, text: `${what}\n\n<page>\n${words.replaceAll("</page>", "")}\n</page>`, attachments: [], comments: [] });
      setError(null);
      toChat();
    });
  /** The rest of the repo that can run beside it. */
  const more = side === "now" && view.command !== null && (view.command.command !== "" || view.command.entry !== undefined) && (view.now.state === "starting" || view.now.state === "ready") ? beside(view.offers, [...parts, ...(view.command.entry === undefined ? [{ name: "", folder: view.command.folder }] : [])]) : [];
  const turn = (id: string, what: "stop" | "start", install = false) => void one.run(async () => void (await client.request("preview.part", { threadId, part: id, what, install })));
  const off = now.state === "off" || now.state === "failed" || part?.state === "ended";
  const byHand = terminal === null || side === "before" || (part?.step && part.id !== "step") ? null : () => void one.run(() => terminal(part?.id ?? null, off));
  const how = now.lines.find((l) => l.startsWith("$ "))?.slice(2) ?? null;
  const where = (part ?? parts[0])?.folder ?? view.command?.folder ?? "";
  const noBefore = view.beforeIs === null && view.before.state === "off";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 px-4 py-2.5">
        <div role="group" aria-label="Version" className="segments">
          <button type="button" aria-pressed={side === "before"} disabled={noBefore} title={isElsewhere(view.command) ? "This page is not started here, so there is none from before" : several ? "Several programs run together here, so there is none from before" : noBefore ? "Nothing is different yet" : view.beforeIs === "branch" ? "As it was when this branch started" : "As it was before the last answer that changed something"} onClick={() => (clear(), show({ before: true }))}>
            Before
          </button>
          <button type="button" aria-pressed={side === "now"} title="As it is now" onClick={() => (clear(), show({ before: false }))}>
            After
          </button>
        </div>
        <button type="button" aria-pressed={place.phone} title="As wide as a phone" onClick={() => show({ phone: !place.phone })} className={toggled(place.phone)}>
          Phone
        </button>
        <button type="button" aria-pressed={picking || picked !== null} disabled={now.state !== "ready"} title="Click something in the page to comment on it" onClick={pick} className={`${toggled(picking || picked !== null)} inline-flex items-center gap-1.5`}>
          <Icon name="comment" size={14} />
          Comment
        </button>
        <button type="button" aria-pressed={said} disabled={now.state !== "ready" || now.lines.length === 0 || (part !== null && !part.page)} title="How it was started, and what its program writes" onClick={() => setSaid(!said)} className={toggled(said)}>
          Output
        </button>
        <form
          className="ml-auto flex min-w-40 flex-1 items-center justify-end gap-0.5"
          onSubmit={(e) => {
            e.preventDefault();
            const to = pageAddress(typed ?? at);
            if (to === null) return setOutside(/^https?:/i.test((typed ?? "").trim()) ? typed!.trim() : "");
            setTyped(null);
            frames.current[side]?.go(to);
          }}
        >
          {typed === null && now.address?.startsWith("localhost") && <span title={`http://${now.address}`} className="shrink-0 font-mono text-xs text-quiet">{now.address.slice("localhost".length)}</span>}
          <input
            aria-label="Address in the page"
            value={typed ?? at}
            readOnly={now.state !== "ready"}
            spellCheck={false}
            onFocus={(e) => {
              setTyped(at);
              requestAnimationFrame(() => e.target.select());
            }}
            onBlur={() => setTyped(null)}
            onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
            onChange={(e) => setTyped(e.target.value)}
            className={`${typed === null ? "field-sizing-content max-w-full" : "flex-1"} min-h-8 min-w-5 rounded-md bg-transparent pr-2 font-mono text-xs text-quiet outline-none hover:text-ink focus:bg-raised focus:px-2 focus:text-ink`}
          />
          <IconButton icon="refresh" label="Load the page again" disabled={now.state !== "ready"} onClick={() => (clear(), setError(null), frames.current[side]?.go(at))} />
          {byHand && <IconButton icon="terminal" label={off ? "Run it in a terminal" : "Open a terminal for it"} disabled={!connected || one.phase !== "ready"} onClick={byHand} />}
          <Menu
            label="More for the preview"
            items={[
              ...(now.port !== null ? [{ text: "Open in a window of its own", onPick: () => void open(`http://${location.hostname}:${now.port}${at}`, "_blank", "noopener") }] : []),
              { text: "Change how it starts", onPick: change },
              ...(view.now.state !== "off" || view.before.state !== "off"
                ? [
                    {
                      text: "Stop the preview",
                      onPick: () =>
                        void stop.run(async () => {
                          await client.request("preview.stop", { threadId });
                          clear();
                        }),
                    },
                  ]
                : []),
            ]}
          />
        </form>
      </div>
      {(several || more.length > 0) && (
        <div className="flex flex-wrap items-center gap-1 px-4 pb-2.5" role="group" aria-label="Programs">
          {(several ? parts : []).map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={p === part}
              title={[p.folder, PART[p.state]].filter(Boolean).join(", ")}
              onClick={() => {
                if (p === part) return;
                fresh();
                setPickedPart(p.id);
                if (p.page) show({ url: null });
              }}
              className={`${toggled(p === part)} inline-flex max-w-full items-center gap-2`}
            >
              <span aria-hidden className={`size-2 shrink-0 rounded-full ${p.state === "failed" ? "bg-bad" : p.state === "ended" ? "bg-edge" : p.state === "starting" ? "animate-pulse bg-good" : "bg-good"}`} />
              <span className="truncate">{p.name}</span>
              <span className="sr-only">{PART[p.state]}</span>
            </button>
          ))}
          {more.length > 0 && (
            <Select
              aria-label="Start another beside it"
              className="min-h-8! border-transparent! bg-transparent! text-sm text-quiet"
              value=""
              disabled={!connected || one.phase !== "ready"}
              options={more.map((o) => ({ value: o.id, label: o.name, note: noteOf(o) }))}
              onPick={(id) => void one.run(async () => void (await client.request("preview.add", { threadId, offer: id })))}
            >
              <Icon name="plus" size={14} />
              {one.phase === "ready" ? "Start another" : "Starting…"}
            </Select>
          )}
          {several && (
            <span className="ml-auto flex items-center gap-1">
              {part !== null && !part.step && part.state !== "failed" && (
                <Button look="quiet" disabled={!connected || one.phase !== "ready"} onClick={() => turn(part.id, part.state === "ended" ? "start" : "stop")}>
                  {part.state === "ended" ? `Start ${part.name}` : `Stop ${part.name}`}
                </Button>
              )}
              <Button disabled={!connected || stop.phase !== "ready"} onClick={() => void stop.run(async () => (await client.request("preview.stop", { threadId }), clear()))}>
                Stop all
              </Button>
            </span>
          )}
        </div>
      )}
      {view[side].notes.filter((n) => !read.includes(n)).map((n) => (
        <Line key={n} onClose={() => setRead([...read, n])}>
          {n}
        </Line>
      ))}
      {picked && <About key={picked.about} {...{ client, threadId, connected, picked }} page={at} side={side} phone={place.phone} onDone={clear} onSent={() => (clear(), toChat())} />}
      {picking && !picked && <Line>Click something in the page. Escape stops it.</Line>}
      {outside !== null && (
        <Line onClose={() => setOutside(null)}>
          {outside === "" ? (
            "Only this page is shown here."
          ) : (
            <>
              This leads out of the page, so it is not opened here:{" "}
              <a href={outside} target="_blank" rel="noopener noreferrer" className="text-accent underline [overflow-wrap:anywhere]">
                {outside}
              </a>
            </>
          )}
        </Line>
      )}
      {strange && now.state === "ready" && (
        <Line>
          This can be looked at, but nothing in it can be picked: it is not a page of its own, or it lets no other script in. Write in the chat what should be different.{" "}
          <button type="button" className="underline" onClick={() => frames.current[side]?.go("/")}>
            Go to the first page
          </button>
        </Line>
      )}
      {silent !== null && now.state === "ready" && (
        <Line onClose={() => setSilent(null)}>
          The page asked <span className="font-mono text-xs">{silent}</span> and got no answer. Start that server if it is off. If it runs, it may only let in pages it knows: add <span className="font-mono text-xs">{`http://${location.hostname}:${now.port}`}</span>, the address of this preview, to the ones it lets in.
        </Line>
      )}
      {error && now.state === "ready" && (
        <Line tone={error.broke ? "bad" : "quiet"} onClose={() => setError(null)}>
          {error.broke ? "The page has an error" : "The page reports a problem"}: {error.text}{" "}
          {side === "now" && (
            <button type="button" className="underline disabled:opacity-50" disabled={fix.busy || !connected} onClick={() => askFix(`The page ${at} ${error.broke ? "has this error" : "writes this problem in the browser's console"} in the preview. Find out why and fix it.`, error.text)}>
              Let {who} fix it
            </button>
          )}
        </Line>
      )}
      {(fix.error || stop.error || step.error || one.error || startError) && (
        <div className="px-4 pb-2">
          <ErrorText>{fix.error ?? stop.error ?? step.error ?? one.error ?? startError}</ErrorText>
        </div>
      )}
      {said && now.lines.length > 0 && now.state === "ready" && (
        <div className="flex flex-col gap-1.5 px-4 pb-2.5">
          <Started how={how} where={where} />
          <Wrote lines={now.lines} className="max-h-48" />
        </div>
      )}
      <div className="flex min-h-0 flex-1 justify-center px-4 pb-4 in-data-full:p-0">
        {(["now", "before"] as const).map((which) => {
          const port = which === side && part !== null ? now.port : view[which].port;
          if (onDevice()) {
            return which === side && now.state === "ready" && port !== null ? (
              <Blank key="away" title="The page only shows on the computer">
                <p className="text-quiet">It runs there, and only that computer can open it. Open this chat there to see it.</p>
              </Blank>
            ) : null;
          }
          return view[which].state === "ready" && port !== null ? (
            <Frame
              key={`${which}:${port}`}
              ref={(h) => void (frames.current[which] = h)}
              port={port}
              first={at}
              title={which === "now" ? "The page as it is now" : "The page as it was before"}
              visible={which === side}
              follow={which !== side ? at : null}
              phone={place.phone}
              onMessage={which === side ? hear : () => {}}
              onStrange={() => which === side && (fresh(), setStrange(true))}
              files={view.command?.command === "" && view.command.port === null && view.command.entry === undefined && which === "now"}
              client={client}
              threadId={threadId}
            />
          ) : null;
        })}
        {now.state === "ready" && now.port === null && part === null && <Output part={{ name: "The program", state: "running", lines: now.lines }} />}
        {part !== null && (!part.page || part.state === "ended") && part.state !== "failed" && <Output part={part} />}
        {now.state !== "ready" && <NotThere now={now} side={side} elsewhere={isElsewhere(view.command)} noBefore={noBefore} busy={fix.busy} connected={connected} start={part !== null && view[side].state !== "failed" ? (install) => (part.step ? void step.run(async () => void (await client.request("preview.step", { threadId }))) : turn(part.id, "start", install)) : start} change={change} askFix={askFix} how={how} where={where} byHand={byHand} before={view.step} step={part?.id === "step"} />}
      </div>
    </div>
  );
}

const PART: Record<PreviewPart["state"], string> = { starting: "is starting", ready: "runs", running: "runs", ended: "has ended", failed: "has stopped with a problem" };
/** One of several programs, as if it ran by itself. */
const ofPart = (s: PreviewSide, p: PreviewPart): PreviewSide => ({ ...s, state: p.state === "running" || p.state === "ended" ? "ready" : p.state, port: p.port, address: p.address, lines: p.lines, problem: p.problem, needs: p.needs });

/** The command it runs with, and where. */
function Started({ how, where }: { how: string | null; where: string }) {
  if (how === null) return null;
  return (
    <p className="text-sm text-quiet [overflow-wrap:anywhere]">
      Started with <span className="font-mono text-xs text-ink">{how}</span> in {where === "" ? "the top folder" : <span className="font-mono text-xs text-ink">{where}</span>}
    </p>
  );
}

/** The end of it is what matters, so it stands there. */
function Wrote({ lines, className }: { lines: readonly string[]; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => void box.current?.scrollTo(0, box.current.scrollHeight), [lines.length, lines.at(-1)]);
  return (
    <div ref={box} className={`${className} shrink-0 overflow-y-auto rounded-md`}>
      <Exact className="text-xs!">{lines.join("\n")}</Exact>
    </div>
  );
}

/** A program without a page: what it says is what there is to see. */
function Output({ part }: { part: Pick<PreviewPart, "name" | "state" | "lines"> & { page?: boolean } }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => void end.current?.scrollTo(0, end.current.scrollHeight), [part.lines.length]);
  return (
    <div className="flex min-h-0 w-full flex-col gap-2.5 pt-1">
      <p className="text-sm text-quiet">
        {part.name} {part.page ? "does not run. This is what it wrote last." : `${PART[part.state]}. It has no page; this is what it writes.`}
      </p>
      <div ref={end} className="min-h-0 overflow-y-auto">
        <Exact className="w-full text-xs!">{part.lines.join("\n")}</Exact>
      </div>
    </div>
  );
}

function Line({ tone = "quiet", onClose, children }: { tone?: "quiet" | "bad"; onClose?: () => void; children: React.ReactNode }) {
  return (
    <div role="status" className={`mx-4 mb-2.5 flex items-start gap-2 rounded-md border border-line bg-card px-3 py-1.5 text-sm ${tone === "bad" ? "text-bad" : "text-quiet"}`}>
      <p className="line-clamp-4 min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</p>
      {onClose && <IconButton icon="close" label="Close" className="size-6!" onClick={onClose} />}
    </div>
  );
}

const DOING = { off: "", copying: "Getting the files ready…", installing: "Installing the packages. This can take some minutes…", starting: "The page is starting…", ready: "", failed: "" };

function NotThere({ now, side, elsewhere, noBefore, busy, connected, start, change, askFix, how, where, byHand, before, step }: { /** What runs first when it is started. */ before: string | null; /** It is about that step itself. */ step: boolean; how: string | null; where: string; /** Null = no terminal here. */ byHand: (() => void) | null; now: PreviewSide; side: "now" | "before"; elsewhere: boolean; noBefore: boolean; busy: boolean; connected: boolean; start: (install?: boolean) => void; change: () => void; askFix: (what: string, words: string) => void }) {
  const who = useWho();
  const slow = useSlow(now.state === "starting" ? now.startedAt : null);
  if (side === "before" && noBefore)
    return (
      <Blank title="There is no page from before yet">
        <p className="text-quiet">As soon as something is different, you can compare it here.</p>
      </Blank>
    );
  const lines = now.lines.length > 0 && <Wrote lines={now.lines} className="max-h-96 w-full" />;
  if (now.state === "off")
    return (
      <Blank title="The preview is off">
        {before !== null && <p className="text-quiet">Start first runs “{before}”, then the programs.</p>}
        <Button look="main" disabled={!connected} onClick={() => start()}>
          Start it
        </Button>
      </Blank>
    );
  const error = now.state === "failed" ? errorIn(now.lines) : null;
  if (now.state === "failed")
    return (
      <div className="flex w-full max-w-xl flex-col items-start gap-3 overflow-y-auto pt-4">
        <h2 className="text-lg font-medium">{step ? "The step before the start failed" : "The page is not there"}</h2>
        <p className="text-quiet">{now.problem}</p>
        {error !== null && <p className="font-mono text-sm text-bad [overflow-wrap:anywhere]">{error}</p>}
        {now.needs !== null && now.needs.command !== "" && <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{now.needs.command}</p>}
        <div className="flex flex-wrap gap-2">
          {now.needs !== null && now.needs.command !== "" && (
            <Button look="main" disabled={!connected} title={now.needs.command} onClick={() => start(true)}>
              Install and start
            </Button>
          )}
          <Button look={now.needs === null || now.needs.command === "" ? "main" : "plain"} disabled={!connected} onClick={() => start()}>
            Start again
          </Button>
          {side === "now" && !elsewhere && now.needs === null && (
            <Button disabled={busy || !connected} onClick={() => askFix(`The page of this repo does not start in the preview. ${now.problem ?? ""} Find out why and fix it.`, now.lines.slice(-40).join("\n") || "It wrote nothing.")}>
              Let {who} fix it
            </Button>
          )}
          {byHand && (
            <Button disabled={!connected} title="Opens a terminal below, in the right folder, and runs the same command there" onClick={byHand}>
              Run it in a terminal
            </Button>
          )}
          <Button look="quiet" onClick={change}>
            Change how it starts
          </Button>
        </div>
        <Started how={how} where={where} />
        {lines}
      </div>
    );
  return (
    <div className="flex w-full max-w-xl flex-col gap-3 pt-4" role="status">
      <p className="flex items-center gap-2.5 text-quiet">
        <span aria-hidden className="size-2 animate-pulse rounded-full bg-good" />
        {DOING[now.state]}
      </p>
      {slow && <p className="text-sm text-quiet">This takes longer than usual. Below is what its program says. It is given 5 minutes.</p>}
      {lines}
    </div>
  );
}

function useSlow(since: string | null): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (since === null) return;
    const timer = setTimeout(() => setSlow(true), Math.max(0, Date.parse(since) + 30_000 - Date.now()));
    return () => clearTimeout(timer);
  }, [since]);
  return slow;
}

interface FrameHandle {
  tell(m: object): void;
  go(path: string): void;
  focus(): void;
}

/** The page has an address of its own, so the browser keeps it away from everything of the app. */
function Frame({ ref, port, first, title, visible, follow, phone, onMessage, onStrange, files, client, threadId }: { ref: (h: FrameHandle | null) => void; port: number; first: string; title: string; visible: boolean; /** The other one is looked at: this one goes along. */ follow: string | null; phone: boolean; onMessage: (m: FromPage) => void; onStrange: () => void; /** Nothing tells the page itself when its files change. */ files: boolean; client: WsClient; threadId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const origin = `http://${location.hostname}:${port}`;
  const [src, setSrc] = useState({ path: first, n: 0 });
  const [there, setThere] = useState(false);
  const at = useRef(first);
  const heard = useRef(0);
  const latest = useRef({ onMessage, onStrange });
  latest.current = { onMessage, onStrange };
  const go = useCallback((path: string) => {
    at.current = path;
    setThere(false);
    setSrc((s) => ({ path, n: s.n + 1 }));
  }, []);
  useEffect(() => {
    if (follow !== null && follow !== at.current) go(follow);
  }, [follow, go]);
  useEffect(() => {
    ref({ tell: (m) => frame.current?.contentWindow?.postMessage({ to: "z7-preview", ...m }, origin), go, focus: () => frame.current?.focus() });
    return () => ref(null);
  }, [go, origin]);
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== origin) return;
      const m = readFromPage(e.data);
      if (!m) return;
      heard.current = Date.now();
      if (m.what === "here") {
        at.current = m.path;
        setThere(true);
      }
      latest.current.onMessage(m);
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, [origin]);
  useEffect(() => (files ? client.onChanged((what, chats) => (what === null || isAbout(what, chats, ["files"], threadId)) && frame.current?.contentWindow?.postMessage({ to: "z7-preview", do: "reload" }, origin)) : undefined), [client, threadId, files, origin]);
  const loaded = () => {
    setThere(true);
    // Every page of ours says hello. One that doesn't is from somewhere else.
    const since = Date.now() - 3000;
    frame.current?.contentWindow?.postMessage({ to: "z7-preview", do: "hello" }, "*");
    setTimeout(() => heard.current < since && latest.current.onStrange(), 1500);
  };
  return (
    <div className={`relative ${visible ? "flex" : "hidden"} min-h-0 max-w-full flex-1 justify-center`}>
      <iframe
        key={src.n}
        ref={frame}
        title={title}
        src={origin + src.path}
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
        onLoad={loaded}
        style={{ width: phone ? PHONE : "100%" }}
        className="h-full max-w-full rounded-lg border border-line bg-white in-data-full:rounded-none in-data-full:border-x-0 in-data-full:border-b-0"
      />
      {!there && (
        <p role="status" className="absolute top-4 rounded-md border border-edge bg-float px-3 py-1.5 text-sm text-quiet shadow-float">
          Loading the page…
        </p>
      )}
    </div>
  );
}

/** What the user says about the thing that was picked: to Claude at once, or with the next message. */
function About({ client, threadId, connected, picked, page, side, phone, onDone, onSent }: { client: WsClient; threadId: string; connected: boolean; picked: Picked; page: string; side: "now" | "before"; phone: boolean; onDone: () => void; onSent: () => void }) {
  const who = useWho();
  const [text, setText] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  const send = useOnce();
  const off = text.trim() === "" || send.busy || !connected;
  const keep = () => client.request("comments.save", { threadId, comment: { id, path: pagePath(page), side: side === "now" ? "now" : "old", line: 1, code: pickedText({ name: picked.name, about: `${picked.about}${phone ? `\nSeen at phone width, ${PHONE} pixels` : ""}` }), text } });
  const go = () =>
    send.run(async (commandId) => {
      await keep();
      await client.request("thread.send", { commandId, threadId, text: "", attachments: [], comments: [id] });
      onSent();
    });
  return (
    <section aria-label={`Comment on ${picked.name}`} className="mx-4 mb-2.5 flex flex-col gap-2 rounded-lg border border-line bg-card p-3">
      <p className="truncate text-sm font-medium">{picked.name}</p>
      <textarea
        aria-label="Your comment"
        autoFocus
        rows={2}
        value={text}
        placeholder="What should be different here?"
        onChange={(e) => {
          setText(e.target.value);
          send.fresh();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!off) go();
          }
        }}
        className="field-sizing-content max-h-40 resize-none bg-transparent outline-none placeholder:text-quiet"
      />
      <ErrorText>{send.error}</ErrorText>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button look="quiet" onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={off} title={`${who} gets it with your next message`} onClick={() => send.run(async () => (await keep(), onDone()))}>
          Keep for later
        </Button>
        <Button look="main" disabled={off} onClick={go}>
          Send to {who}
        </Button>
      </div>
    </section>
  );
}
