import { useEffect, useState } from "react";
import type { SlackChannel } from "../../../../shared/protocol.ts";
import { whenText } from "../../logic/context.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, TextField } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { SlackDialog } from "../settings/SlackDialog.tsx";

const WAYS = [
  { id: "link", text: "A link" },
  { id: "channel", text: "A channel" },
  { id: "search", text: "Search" },
] as const;
type Way = (typeof WAYS)[number]["id"];

/** A thread by its link, a stretch of a channel, or something found by its words. */
export function SlackPane({ client, link, onOpen }: { client: WsClient; link: string; onOpen: (id: string) => void }) {
  const slack = useAnswer(client, "slack.get", {}, ["slack"]);
  const [way, setWay] = useState<Way>("link");
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = async (what: { link: string } | { channel: string; since: string; until: string | null }) => {
    setBusy(true);
    setError(null);
    try {
      onOpen((await client.request("slack.read", what)).id);
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  const s = slack.data;
  if (!s) return <ErrorText>{slack.error}</ErrorText>;
  if (s.state === "none" || s.state === "signed-out")
    return (
      <>
        <Blank title={s.state === "none" ? "Slack is not connected" : "Slack no longer takes your token"}>
          <p className="text-quiet">Connect your account once. Then you can add threads and parts of channels to your messages. The app only reads, it never writes in Slack.</p>
          <Button look="main" onClick={() => setConnecting(true)}>
            {s.state === "none" ? "Connect Slack" : "Connect it again"}
          </Button>
        </Blank>
        {connecting && <SlackDialog client={client} slack={s} onClose={() => setConnecting(false)} />}
      </>
    );
  return (
    <>
      <div role="group" aria-label="How to find it" className="flex gap-1 self-start rounded-md bg-raised p-1">
        {WAYS.map((w) => (
          <button
            key={w.id}
            type="button"
            aria-pressed={way === w.id}
            onClick={() => {
              setWay(w.id);
              setError(null);
            }}
            className={`min-h-8 rounded-md px-3 text-sm ${way === w.id ? "bg-card font-medium" : "text-quiet hover:text-ink"}`}
          >
            {w.text}
          </button>
        ))}
      </div>
      {way === "link" && <ByLink start={link} busy={busy} onRead={(l) => void read({ link: l })} />}
      {way === "channel" && <ByChannel client={client} busy={busy} onRead={(c) => void read(c)} />}
      {way === "search" && <BySearch client={client} busy={busy} onRead={(l) => void read({ link: l })} />}
      {busy && <p className="text-sm text-quiet">Reading in Slack… A lot of messages can take a minute.</p>}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

function ByLink({ start, busy, onRead }: { start: string; busy: boolean; onRead: (link: string) => void }) {
  const [link, setLink] = useState(start);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && link.trim() !== "") onRead(link);
      }}
    >
      <label className="flex flex-col gap-1.5 text-sm text-quiet">
        Link to a message or thread
        <span className="flex flex-wrap gap-2">
          <TextField autoFocus type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://yourteam.slack.com/archives/…" spellCheck={false} autoComplete="off" className="flex-[1_1_240px]" />
          <Button type="submit" look="main" disabled={busy || link.trim() === ""}>
            Look at it
          </Button>
        </span>
      </label>
      <p className="text-sm text-quiet">In Slack, rest the pointer on the message, open its menu (the three dots) and press “Copy link”. The whole thread comes along.</p>
    </form>
  );
}

const STRETCH = [
  { value: "day", label: "The last day" },
  { value: "week", label: "The last 7 days" },
  { value: "since", label: "Since a day…" },
] as const;
const DAY = 86_400_000;

function ByChannel({ client, busy, onRead }: { client: WsClient; busy: boolean; onRead: (what: { channel: string; since: string; until: string | null }) => void }) {
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState("");
  const [channel, setChannel] = useState<SlackChannel | null>(null);
  const [stretch, setStretch] = useState<(typeof STRETCH)[number]["value"]>("day");
  const [date, setDate] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const { data, error } = useAnswer(client, "slack.channels", { text: asked }, []);
  if (channel === null)
    return (
      <div className="flex flex-col gap-2">
        <TextField autoFocus type="search" aria-label="Find a channel or a person" placeholder="Channel or person" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        {!data && !error && <p className="text-sm text-quiet">Looking…</p>}
        {data?.channels.length === 0 && <p className="text-sm text-quiet">No channel found. Try a part of its name.</p>}
        <ul className="flex flex-col">
          {data?.channels.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => setChannel(c)} className="flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 text-left hover:bg-hover">
                <Icon name={c.kind === "private" ? "lock" : c.kind === "channel" ? "slack" : "comment"} size={14} className="text-quiet" />
                <span className="truncate">{c.name.replace(/^#/, "")}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  const since = stretch === "since" ? (date === "" ? null : new Date(`${date}T00:00`)) : new Date(Date.now() - (stretch === "day" ? DAY : 7 * DAY));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate font-medium">{channel.name}</span>
        <Button look="quiet" onClick={() => setChannel(null)}>
          Another one
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select autoFocus aria-label="Which stretch" value={stretch} onPick={setStretch} options={[...STRETCH]} />
        {stretch === "since" && <TextField type="date" aria-label="Since" max={new Date().toLocaleDateString("sv")} value={date} onChange={(e) => setDate(e.target.value)} />}
        <Button look="main" disabled={busy || !since || Number.isNaN(since.getTime())} onClick={() => since && onRead({ channel: channel.id, since: since.toISOString(), until: null })}>
          Look at it
        </Button>
      </div>
      <p className="text-sm text-quiet">Threads that began in this time come with their answers.</p>
    </div>
  );
}

function BySearch({ client, busy, onRead }: { client: WsClient; busy: boolean; onRead: (link: string) => void }) {
  const [words, setWords] = useState("");
  const [asked, setAsked] = useState("");
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setAsked(words.trim());
        }}
      >
        <TextField autoFocus type="search" aria-label="Words in the message" placeholder="Words in the message" value={words} onChange={(e) => setWords(e.target.value)} className="flex-1" />
        <Button type="submit" disabled={words.trim() === ""}>
          Search
        </Button>
      </form>
      {asked !== "" && <Found key={asked} client={client} words={asked} busy={busy} onRead={onRead} />}
    </div>
  );
}

function Found({ client, words, busy, onRead }: { client: WsClient; words: string; busy: boolean; onRead: (link: string) => void }) {
  const { data, error } = useAnswer(client, "slack.search", { text: words }, []);
  return (
    <>
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="text-sm text-quiet">Searching…</p>}
      {data?.found.length === 0 && <p className="text-sm text-quiet">Nothing found. Try other words.</p>}
      <ul className="flex flex-col">
        {data?.found.map((f) => (
          <li key={f.link} className="border-t border-line first:border-t-0">
            <button type="button" disabled={busy} onClick={() => onRead(f.link)} className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2.5 text-left enabled:hover:bg-hover disabled:opacity-60">
              <span className="text-xs text-quiet">
                {f.channel} · {f.who} · {whenText(f.at)}
              </span>
              <span className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{f.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
