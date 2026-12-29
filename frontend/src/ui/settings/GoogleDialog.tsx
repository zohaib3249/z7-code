import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GoogleView } from "../../../../shared/protocol.ts";
import { readGoogleFile } from "../../logic/googleFile.ts";
import { plainError } from "../../logic/errors.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { useNow } from "../hooks.ts";
import { Confirm } from "../Confirm.tsx";

export const GOOGLE_STATE: Record<GoogleView["state"], { text: string; bad: boolean }> = {
  none: { text: "Not connected. Saved transcripts could be picked from your Drive", bad: false },
  ok: { text: "Transcripts from your Drive can go along with your messages. Only read", bad: false },
  "signed-out": { text: "Google ended the sign-in. Sign in again.", bad: true },
  unreachable: { text: "Google can't be reached right now. It is tried again by itself.", bad: true },
};

const Out = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
    {children}
  </a>
);

export function GoogleDialog({ client, google, onClose }: { client: WsClient; google: GoogleView; onClose: () => void }) {
  const [other, setOther] = useState(false);
  /** Google's sign-in page, made for this one time. */
  const [url, setUrl] = useState<string | null>(null);
  const done = url !== null && !google.waiting;
  // Back from Google and it worked: nothing is left to fill in.
  if (done && google.problem === null && google.state === "ok") {
    setUrl(null);
    setOther(false);
  }
  const form = other || google.state === "none";
  return (
    <Dialog title={google.state === "none" ? "Connect Google Meet" : "Google Meet"} onClose={onClose} className="max-h-[92dvh]">
      <div className="min-h-0 overflow-y-auto">
        {url !== null && !(done && google.problem !== null) ? (
          <SignIn url={url} onBack={() => setUrl(null)} />
        ) : form ? (
          google.ready && !other ? <OnePress client={client} google={google} onUrl={setUrl} /> : <Connect client={client} google={google} onUrl={setUrl} />
        ) : (
          <Connected client={client} google={google} onOther={() => setOther(true)} onUrl={setUrl} onClose={onClose} />
        )}
      </div>
    </Dialog>
  );
}

function SignIn({ url, onBack }: { url: string; onBack: () => void }) {
  const [gone, setGone] = useState(false);
  return (
    <div className="flex flex-col items-start gap-4 p-4">
      <p>Now sign in at Google and allow the app to see files made by Google Meet. If a box for this is shown, tick it.</p>
      <p className="text-sm text-quiet">If Google says it has not checked this app, press “Continue”.</p>
      <a href={url} target="_blank" rel="noopener noreferrer" autoFocus onClick={() => setGone(true)} className="inline-flex min-h-8 items-center rounded-md bg-main px-3 text-sm font-medium text-on-main hover:brightness-110">
        {gone ? "Open Google’s sign-in again" : "Sign in with Google"}
      </a>
      {gone && (
        <p role="status" className="text-sm text-quiet">
          Waiting until you are done there…
        </p>
      )}
      <Button look="quiet" className="self-end" onClick={onBack}>
        Back
      </Button>
    </div>
  );
}

const READS = "The app can only read files that Google Meet made, nothing else in your Drive. The sign-in is kept encrypted on this computer, and agents never get it.";

function OnePress({ client, google, onUrl }: { client: WsClient; google: GoogleView; onUrl: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(google.problem);
  // Asked for before the press, so the press itself opens Google and no browser holds it back.
  useEffect(() => {
    let gone = false;
    client.request("google.start", { clientId: null }).then(
      (r) => gone || setUrl(r.url),
      (err: unknown) => gone || setError(plainError(err)),
    );
    return () => {
      gone = true;
    };
  }, [client]);
  return (
    <div className="flex flex-col items-start gap-4 p-4">
      <p>Transcripts that Google Meet saved can then be picked for a message.</p>
      <ErrorText>{error}</ErrorText>
      <Button look="main" disabled={url === null} onClick={() => (window.open(url!, "_blank", "noopener"), onUrl(url!))}>
        Sign in with Google
      </Button>
      <p className="text-sm text-quiet">{READS}</p>
    </div>
  );
}

function Connect({ client, google, onUrl }: { client: WsClient; google: GoogleView; onUrl: (url: string) => void }) {
  const [clientId, setClientId] = useState(google.clientId ?? "");
  // Only here until it is sent; the page never gets it back.
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(google.problem);
  const pick = useRef<HTMLInputElement>(null);
  const start = async (given: { clientId: string; secret: string }) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onUrl((await client.request("google.start", given)).url);
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  const take = async (file: File | undefined) => {
    setOver(false);
    if (!file) return;
    const got = file.size > 20_000 ? null : readGoogleFile(await file.text());
    if (got === null) setError("This is not the file from Google. It is called client_secret_….json and comes from step 3.");
    else if (got === "web") setError("This file is for a website. Create the client again and pick “Desktop app” as its type.");
    else await start(got);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void start({ clientId, secret });
  };
  const field = "flex flex-col gap-1.5 text-sm text-quiet";
  return (
    <div className="flex flex-col gap-4 p-4">
      <p className="text-sm text-quiet">Google wants every app to be registered once. It takes about three minutes, and colleagues can use the same file. Without it you can still drop or paste a transcript.</p>
      <ol className="flex list-decimal flex-col gap-2 pl-5 marker:text-quiet">
        <li>
          <Out href="https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com">Switch on Google Drive</Out>. If it asks for a project, make one with any name.
        </li>
        <li>
          <Out href="https://console.cloud.google.com/auth/overview/create">Fill in the short form</Out>. As audience pick “Internal”. If you can’t, pick “External” and add your own address as a test user; Google then asks you to sign in again every 7 days.
        </li>
        <li>
          <Out href="https://console.cloud.google.com/auth/clients/create">Create a client</Out> of the type “Desktop app” and press “Download JSON”.
        </li>
      </ol>
      <div onDragOver={(e) => (e.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDrop={(e) => (e.preventDefault(), void take(e.dataTransfer.files[0]))} className={`flex flex-col items-center gap-2.5 rounded-lg border border-dashed p-5 text-center ${over ? "border-accent bg-hover" : "border-edge"}`}>
        <p>Drop the downloaded file here</p>
        <Button look="main" disabled={busy} onClick={() => pick.current?.click()}>
          {busy ? "One moment…" : "Choose the file"}
        </Button>
        <input ref={pick} type="file" accept=".json,application/json" hidden onChange={(e) => (void take(e.target.files?.[0]), (e.target.value = ""))} />
      </div>
      <ErrorText>{error}</ErrorText>
      <details>
        <summary className="cursor-pointer text-sm text-quiet">Type the ID and secret instead</summary>
        <form onSubmit={submit} className="flex flex-col gap-3 pt-3">
          <label className={field}>
            Client ID
            <TextField value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" spellCheck={false} autoComplete="off" />
          </label>
          <label className={field}>
            Client secret
            <TextField type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
          </label>
          <Button type="submit" className="self-end" disabled={busy || clientId.trim() === "" || secret.trim() === ""}>
            Next
          </Button>
        </form>
      </details>
      <p className="text-sm text-quiet">{READS}</p>
    </div>
  );
}

function Connected({ client, google, onOther, onUrl, onClose }: { client: WsClient; google: GoogleView; onOther: () => void; onUrl: (url: string) => void; onClose: () => void }) {
  const [busy, setBusy] = useState<"check" | "in" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const now = useNow();
  const run = async (what: "check" | "in") => {
    setBusy(what);
    setError(null);
    try {
      if (what === "in") onUrl((await client.request("google.start", { clientId: null })).url);
      else await client.request("google.check", {});
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };
  const { text, bad } = GOOGLE_STATE[google.state];
  const out = google.state === "signed-out";
  return (
    <div className="flex flex-col gap-4 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 [overflow-wrap:anywhere]">
        <dt className="text-quiet">You</dt>
        <dd>{google.email || "Signed in"}</dd>
        <dt className="text-quiet">State</dt>
        <dd role="status" className={bad ? "text-ask" : ""}>
          {bad ? text : "Works"}
          {google.checkedAt && <span className="text-quiet"> · tried {age(google.checkedAt, now)}</span>}
        </dd>
      </dl>
      {out && <p className="text-sm text-quiet">If this happens every 7 days: the registration at Google is “External” and in testing. Make it “Internal” there to stay signed in.</p>}
      <ErrorText>{error ?? google.problem}</ErrorText>
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="quiet" disabled={busy !== null} className="text-bad!" onClick={() => setLeaving(true)}>
          Disconnect
        </Button>
        <Button disabled={busy !== null} onClick={onOther}>
          Use another file
        </Button>
        <Button look="main" disabled={busy !== null} onClick={() => void run(out ? "in" : "check")}>
          {out ? "Sign in again" : busy === "check" ? "Trying it…" : "Try it now"}
        </Button>
      </div>
      {leaving && (
        <Confirm title="Disconnect Google?" yes="Disconnect" work={() => client.request("google.disconnect", {})} then={onClose} onClose={() => setLeaving(false)}>
          The sign-in ends, also at Google, and the secret is removed from this computer. What you added to messages stays.
        </Confirm>
      )}
    </div>
  );
}
