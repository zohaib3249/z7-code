import { useState } from "react";
import type { RepoList, SignInState } from "../../../shared/protocol.ts";
import { plainError } from "../logic/errors.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, ErrorText, Switch } from "./bits.tsx";
import { useAction, useAnswer } from "./hooks.ts";

const STATE = { ok: null, "signed-out": "Its sign-in has ended.", unreachable: "GitHub can't be reached right now." };

/** The GitHub accounts on this computer: which ones to show, and signing in with another. Changes count at once. */
export function Accounts({ client, repos, signIn }: { client: WsClient; repos: RepoList | null; signIn: SignInState }) {
  const [error, setError] = useState<string | null>(null);
  const show = (login: string, on: boolean) => {
    const hidden = (repos?.accounts ?? []).filter((a) => a.hidden && a.login !== login).map((a) => a.login);
    setError(null);
    client.request("settings.update", { patch: { hiddenAccounts: on ? hidden : [...hidden, login] } }).catch((err: unknown) => setError(plainError(err)));
  };
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-line">
        {repos?.accounts.map((a) => (
          <li key={`${a.host}/${a.login}`} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate">{a.login}</p>
              <p className="text-sm text-quiet">
                {a.host !== "github.com" && `${a.host} · `}
                {a.repos === 1 ? "1 repo" : `${a.repos} repos`}
                {STATE[a.state] && <span className="text-ask"> · {STATE[a.state]}</span>}
              </p>
            </div>
            {a.state === "signed-out" && <SignInButton client={client} host={a.host} busy={signIn.state === "waiting"} label={`Sign in again as ${a.login}`} text="Sign in again" />}
            <Switch label={`Show ${a.login}`} on={!a.hidden} onChange={(on) => show(a.login, on)} />
          </li>
        ))}
        {repos?.accounts.length === 0 && <li className="py-3 text-sm text-quiet">{repos.refreshing ? "Looking for accounts…" : "No account is signed in yet. You can also go on without one and work on repos that are on this computer."}</li>}
        {!repos && <li className="py-3 text-sm text-quiet">Loading…</li>}
        {repos?.ghMissing ? (
          <li className="py-3">
            <GhMissing client={client} />
          </li>
        ) : (
          <li className="flex items-center gap-3 py-3">
            <p className="flex-1">{repos?.accounts.length ? "Use another account" : "Use a GitHub account"}</p>
            <SignInButton client={client} host="github.com" busy={signIn.state === "waiting"} label="Sign in with GitHub" text="Sign in" />
          </li>
        )}
      </ul>
      <SshKeyRow client={client} />
      <SignInCard client={client} signIn={signIn} />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function SignInButton({ client, host, busy, label, text }: { client: WsClient; host: string; busy: boolean; label: string; text: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <ErrorText>{error}</ErrorText>
      <Button
        disabled={busy}
        aria-label={label}
        onClick={() => {
          setError(null);
          client.request("signIn.start", { host }).catch((err: unknown) => setError(plainError(err)));
        }}
      >
        {text}
      </Button>
    </>
  );
}

/** Signing in goes through GitHub's own program: without it, it is installed the way this computer does it, then the sign-in starts. */
function GhMissing({ client }: { client: WsClient }) {
  const how = useAnswer(client, "signIn.ghHow", {}, ["repos"]).data;
  const install = useAction({ again: true });
  const again = useAction({ again: true });
  return (
    <div className="flex flex-col gap-2">
      <p>Signing in to GitHub needs GitHub’s own program, which is not on this computer yet.</p>
      <p className="text-sm text-quiet">
        {how && how.tries.length > 0 ? `Install it here: it runs “${how.tries[0]}”${how.tries.length > 1 ? ", and if that doesn’t work the next way this computer has" : ""}, then GitHub opens for you to sign in.` : <>{how?.note ? `${how.note} ` : "Install it from "}{!how?.note && <a href={how?.page ?? "https://cli.github.com"} target="_blank" rel="noreferrer" className="text-accent hover:underline">GitHub’s page</a>}{!how?.note && ", then press Check again."} Or use an SSH key below.</>}
      </p>
      <ErrorText>{install.error ?? again.error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        {how && how.tries.length > 0 && (
          <Button look="main" disabled={install.phase !== "ready"} onClick={() => void install.run(() => client.request("signIn.ghInstall", {}))}>
            {install.phase === "ready" ? "Install and sign in" : "Installing…"}
          </Button>
        )}
        <Button disabled={again.phase !== "ready"} onClick={() => void again.run(() => client.request("repos.refresh", {}))}>
          Check again
        </Button>
      </div>
    </div>
  );
}

/** The other way in: an SSH key that GitHub knows. Made here when there is none; one that is there stays as it is. */
function SshKeyRow({ client }: { client: WsClient }) {
  const [open, setOpen] = useState(false);
  const key = useAnswer(client, "sshKey.get", {}, []);
  const make = useAction({ again: true });
  const [check, setCheck] = useState<{ busy: boolean; said: string | null; ok: boolean }>({ busy: false, said: null, ok: false });
  const publicKey = key.data?.publicKey ?? null;
  const test = () => {
    setCheck({ busy: true, said: null, ok: false });
    client.request("sshKey.check", {}).then((r) => setCheck({ busy: false, said: r.message, ok: r.login !== null }), (err: unknown) => setCheck({ busy: false, said: plainError(err), ok: false }));
  };
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="self-start text-sm text-accent hover:underline">
        Use an SSH key instead
      </button>
    );
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line p-3">
      <p className="font-medium">SSH key</p>
      {publicKey === null ? (
        <>
          <p className="text-sm text-quiet">There is no SSH key on this computer yet. Make one, then add it to your GitHub account.</p>
          <ErrorText>{make.error}</ErrorText>
          <Button disabled={make.phase !== "ready"} onClick={() => void make.run(async () => (await client.request("sshKey.make", {}), key.refresh()))} className="self-start">
            Make a key
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-quiet">Copy this key and add it on GitHub’s page, then check that it works.</p>
          <code className="block max-h-24 overflow-auto rounded bg-raised p-2 font-mono text-xs [overflow-wrap:anywhere]">{publicKey}</code>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void navigator.clipboard.writeText(publicKey)}>Copy</Button>
            <a href="https://github.com/settings/ssh/new" target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-accent hover:underline">
              Add it on GitHub
            </a>
            <Button disabled={check.busy} onClick={test}>
              {check.busy ? "Checking…" : "Check it works"}
            </Button>
          </div>
          {check.said && <p role="status" className={`text-sm ${check.ok ? "text-good" : "text-ask"}`}>{check.said}</p>}
        </>
      )}
    </div>
  );
}

function SignInCard({ client, signIn }: { client: WsClient; signIn: SignInState }) {
  if (signIn.state === "failed") return <ErrorText>{signIn.message}</ErrorText>;
  if (signIn.state === "done") {
    return (
      <p role="status" className="text-sm text-good">
        {signIn.login ? `Signed in as ${signIn.login}.` : "Signed in."}
      </p>
    );
  }
  if (signIn.state !== "waiting") return null;
  return <Waiting key={signIn.code} client={client} code={signIn.code} url={signIn.url} />;
}

function Waiting({ client, code, url }: { client: WsClient; code: string | null; url: string }) {
  const [copied, setCopied] = useState(false);
  const cancel = useAction();
  return (
    <div role="status" className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
      {code ? (
        <>
          <p>Copy this code, then enter it on GitHub and pick the account you want to use.</p>
          <p className="font-mono text-xl tracking-widest select-all">{code}</p>
          <div className="flex flex-wrap gap-2">
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => void navigator.clipboard.writeText(code).then(
                () => setCopied(true),
                () => {},
              )}
              className="inline-flex min-h-8 items-center rounded-md bg-main px-3 text-sm font-medium text-on-main hover:brightness-110"
            >
              Copy the code and open GitHub
            </a>
            <CancelButton cancel={cancel} client={client} />
          </div>
          <p className="text-sm text-quiet">{copied ? "Copied. " : ""}This page goes on by itself when you are done there. The code is good for 15 minutes.</p>
        </>
      ) : (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-quiet">Getting a code from GitHub…</p>
          <CancelButton cancel={cancel} client={client} />
        </div>
      )}
      <ErrorText>{cancel.error}</ErrorText>
    </div>
  );
}

const CancelButton = ({ cancel, client }: { cancel: ReturnType<typeof useAction>; client: WsClient }) => (
  <Button disabled={cancel.phase !== "ready"} onClick={() => void cancel.run(() => client.request("signIn.cancel", {}))}>
    Cancel
  </Button>
);
