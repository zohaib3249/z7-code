import { useEffect, useRef, useState, type DragEvent } from "react";
import type { GoogleTranscript } from "../../../../shared/protocol.ts";
import { fileData, whenText } from "../../logic/context.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { GoogleDialog } from "../settings/GoogleDialog.tsx";

/** A transcript: dropped, chosen, pasted, or from the user's Google Drive. */
export function MeetingPane({ client, onOpen }: { client: WsClient; onOpen: (id: string) => void }) {
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const read = async (work: () => Promise<{ id: string }>) => {
    setBusy(true);
    setError(null);
    try {
      onOpen((await work()).id);
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  const file = (files: FileList | null) => {
    const [f] = files ?? [];
    if (f && !busy) void read(async () => client.request("meeting.read", { name: f.name, data: await fileData(f) }));
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(false);
      file(e.dataTransfer.files);
    },
  };
  return (
    <>
      <section aria-label="A transcript you have" {...drop} className={`flex flex-col gap-3 rounded-lg border border-dashed p-4 ${over ? "border-accent bg-accent/8" : "border-edge"}`}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-[1_1_220px]">
            <p className="font-medium">Drop a transcript here</p>
            <p className="text-sm text-quiet">Saved from Google Meet (.docx or .txt), or a .vtt, .srt or .md file</p>
          </div>
          <Button disabled={busy} onClick={() => input.current!.click()}>
            Choose a file
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            accept=".docx,.txt,.vtt,.srt,.md,text/plain,text/vtt"
            onChange={(e) => {
              file(e.target.files);
              e.target.value = ""; // the same file can be picked again
            }}
          />
        </div>
        <textarea aria-label="Or paste the text" placeholder="Or paste the text here" rows={5} value={text} onChange={(e) => setText(e.target.value)} className="field max-h-[32vh] min-h-24 resize-y px-3 py-2 text-sm focus:border-accent" />
        {(text.trim() !== "" || busy) && (
          <Button look="main" className="self-end" disabled={busy} onClick={() => void read(() => client.request("meeting.read", { name: "", text }))}>
            {busy ? "Reading…" : "Look at it"}
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
      </section>
      <FromGoogle client={client} busy={busy} onPick={(t) => void read(() => client.request("google.read", { id: t.id }))} />
    </>
  );
}

function FromGoogle({ client, busy, onPick }: { client: WsClient; busy: boolean; onPick: (t: GoogleTranscript) => void }) {
  const google = useAnswer(client, "google.get", {}, ["google"]);
  const [open, setOpen] = useState(false);
  const g = google.data;
  if (!g) return <ErrorText>{google.error}</ErrorText>;
  if (open && g.state === "ok") setOpen(false); // connected: on to the transcripts
  return (
    <section aria-label="From Google Meet" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-[1_1_220px]">
          <h3 className="font-medium">Get it from Google</h3>
          <p className="text-sm text-quiet">{g.state === "none" ? "Connect your Google account once, then your newest transcripts show here." : g.state === "signed-out" ? "Google ended the sign-in." : `Transcripts in the Drive of ${g.email}`}</p>
        </div>
        {(g.state === "none" || g.state === "signed-out") && <Button onClick={() => setOpen(true)}>{g.state === "none" ? "Connect Google" : "Sign in again"}</Button>}
      </div>
      {(g.state === "ok" || g.state === "unreachable") && <Transcripts key={g.email} client={client} busy={busy} onPick={onPick} />}
      {open && <GoogleDialog client={client} google={g} onClose={() => setOpen(false)} />}
    </section>
  );
}

function Transcripts({ client, busy, onPick }: { client: WsClient; busy: boolean; onPick: (t: GoogleTranscript) => void }) {
  const [rows, setRows] = useState<GoogleTranscript[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async (from: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const got = await client.request("google.transcripts", { next: from });
      setRows((r) => (from === null ? got.transcripts : [...(r ?? []), ...got.transcripts]));
      setNext(got.next);
    } catch (err) {
      setError(plainError(err));
    }
    setLoading(false);
  };
  useEffect(() => void load(null), []);
  return (
    <>
      <ul className="flex flex-col">
        {rows?.map((t) => (
          <li key={t.id} className="border-t border-line">
            <button type="button" disabled={busy} title={t.name} onClick={() => onPick(t)} className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-2 text-left enabled:hover:bg-hover disabled:opacity-60">
              <Icon name="meeting" size={15} className="text-quiet" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="[overflow-wrap:anywhere]">{t.title}</span>
                <span className="text-xs text-quiet">{whenText(t.at)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {rows?.length === 0 && <p className="text-sm text-quiet">Google Meet has saved no transcript for this account yet. Turn on “Transcripts” in a meeting, and it shows here a few minutes after the end.</p>}
      {loading && rows === null && <p className="text-sm text-quiet">Looking in Google Drive…</p>}
      <ErrorText>{error}</ErrorText>
      {error && rows === null ? (
        <Button className="self-start" onClick={() => void load(null)}>
          Try again
        </Button>
      ) : (
        next && (
          <Button look="quiet" className="self-start" disabled={loading} onClick={() => void load(next)}>
            {loading ? "Loading…" : "Show older ones"}
          </Button>
        )
      )}
    </>
  );
}

