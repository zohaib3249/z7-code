import { useState, type FormEvent } from "react";
import type { SlackView } from "../../../../shared/protocol.ts";
import { SLACK_RIGHTS } from "../../../../shared/slackRights.ts";
import { plainError } from "../../logic/errors.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { useNow } from "../hooks.ts";
import { Confirm } from "../Confirm.tsx";

/** Slack's page for a new app, with the name and every right filled in. */
const NEW_APP = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(
  JSON.stringify({ display_information: { name: "Z7 Code", description: "Reads threads I pick, on my own computer" }, oauth_config: { scopes: { user: Object.keys(SLACK_RIGHTS) } }, settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false } }),
)}`;

export function SLACK_STATE(s: SlackView): { text: string; bad: boolean } {
  if (s.state === "none") return { text: "Not connected. You could add threads to your messages", bad: false };
  if (s.state === "signed-out") return { text: "Slack no longer takes your token. Connect it again.", bad: true };
  if (s.state === "unreachable") return { text: "Slack can't be reached right now. It is tried again by itself.", bad: true };
  if (s.missing.length > 0) return { text: "Works, but some rights are missing", bad: true };
  return { text: `Threads from ${s.team} can go along with your messages. Only read`, bad: false };
}

export function SlackDialog({ client, slack, onClose }: { client: WsClient; slack: SlackView; onClose: () => void }) {
  const [form, setForm] = useState(slack.state === "none" || slack.state === "signed-out");
  return (
    <Dialog title={form ? "Connect Slack" : "Slack"} onClose={onClose} className="max-h-[92dvh]">
      <div className="min-h-0 overflow-y-auto">{form ? <Connect client={client} onDone={() => setForm(false)} /> : <Connected client={client} slack={slack} onOther={() => setForm(true)} onClose={onClose} />}</div>
    </Dialog>
  );
}

function Connect({ client, onDone }: { client: WsClient; onDone: () => void }) {
  // Only here until it is sent; the page never gets it back.
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.request("slack.connect", { token });
      setToken("");
      onDone();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4 p-4">
      <p className="text-sm text-quiet">Slack gives access through a small app of your own. You make it once, in about two minutes.</p>
      <ol className="flex list-decimal flex-col gap-2 pl-5 marker:text-quiet">
        <li>
          Open{" "}
          <a href={NEW_APP} target="_blank" rel="noopener noreferrer" className="text-accent underline">
            Slack’s page for a new app
          </a>
          , pick your workspace and press “Create”. Its name and rights are filled in already.
        </li>
        <li>Press “Install to Workspace”, then “Allow”. In some workspaces an admin has to agree first.</li>
        <li>In the menu on the left open “OAuth & Permissions”. Copy the “User OAuth Token”; it begins with xoxp-.</li>
      </ol>
      <label className="flex flex-col gap-1.5 text-sm text-quiet">
        User OAuth Token
        <TextField type="password" autoFocus value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="xoxp-…" />
      </label>
      <details className="text-sm text-quiet">
        <summary className="hover:text-ink">What the app may do</summary>
        <ul className="mt-2 flex list-disc flex-col gap-0.5 pl-5">
          {Object.entries(SLACK_RIGHTS).map(([right, words]) => (
            <li key={right}>
              {words} <span className="font-mono text-xs">({right})</span>
            </li>
          ))}
        </ul>
      </details>
      <p className="text-sm text-quiet">It can only read. The token is kept encrypted on this computer. Agents never get it; they see only what you add to a message.</p>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" look="main" className="self-end" disabled={busy || token.trim() === ""}>
        {busy ? "Trying it…" : "Connect"}
      </Button>
    </form>
  );
}

function Connected({ client, slack, onOther, onClose }: { client: WsClient; slack: SlackView; onOther: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState<"check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const now = useNow();
  const run = async (what: "check") => {
    setBusy(what);
    setError(null);
    try {
      await client.request("slack.check", {});
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };
  const { text, bad } = SLACK_STATE(slack);
  return (
    <div className="flex flex-col gap-4 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 [overflow-wrap:anywhere]">
        <dt className="text-quiet">Workspace</dt>
        <dd>{slack.team}</dd>
        <dt className="text-quiet">You</dt>
        <dd>{slack.name}</dd>
        <dt className="text-quiet">State</dt>
        <dd role="status" className={bad ? "text-ask" : ""}>
          {bad ? text : "Works"}
          {slack.checkedAt && <span className="text-quiet"> · tried {age(slack.checkedAt, now)}</span>}
        </dd>
      </dl>
      {slack.missing.length > 0 && (
        <div className="text-sm">
          <p>Your Slack app is not allowed to:</p>
          <ul className="my-1.5 flex list-disc flex-col gap-0.5 pl-5">
            {slack.missing.map((m) => (
              <li key={m}>
                {SLACK_RIGHTS[m] ?? m} <span className="font-mono text-xs text-quiet">({m})</span>
              </li>
            ))}
          </ul>
          <p className="text-quiet">
            Add these as “User Token Scopes” under “OAuth & Permissions” of{" "}
            <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer" className="text-accent underline">
              your app
            </a>
            , install it again, and press “Try it now”.
          </p>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap justify-end gap-2">
        <Button look="quiet" disabled={busy !== null} className="text-bad!" onClick={() => setLeaving(true)}>
          Disconnect
        </Button>
        <Button disabled={busy !== null} onClick={onOther}>
          Use another token
        </Button>
        <Button look="main" disabled={busy !== null} onClick={() => void run("check")}>
          {busy === "check" ? "Trying it…" : "Try it now"}
        </Button>
      </div>
      {leaving && (
        <Confirm title="Disconnect Slack?" yes="Disconnect" work={() => client.request("slack.disconnect", {})} then={onClose} onClose={() => setLeaving(false)}>
          The token is removed from this computer. What you added to messages stays.
        </Confirm>
      )}
    </div>
  );
}
