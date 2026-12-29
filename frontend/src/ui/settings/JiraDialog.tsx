import { useState, type FormEvent } from "react";
import type { JiraView } from "../../../../shared/protocol.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { useNow } from "../hooks.ts";
import { Confirm } from "../Confirm.tsx";

const TOKENS = "https://id.atlassian.com/manage-profile/security/api-tokens";

export const JIRA_STATE: Record<JiraView["state"], { text: string; bad: boolean }> = {
  none: { text: "Not connected. Your tickets and mentions would show under Automations", bad: false },
  ok: { text: "Your tickets and mentions show under Automations", bad: false },
  "signed-out": { text: "Jira no longer takes your token. Connect it again.", bad: true },
  unreachable: { text: "Jira can't be reached right now. It is tried again by itself.", bad: true },
};

export function JiraDialog({ client, jira, onClose }: { client: WsClient; jira: JiraView; onClose: () => void }) {
  const [form, setForm] = useState(jira.state === "none" || jira.state === "signed-out");
  return (
    <Dialog title={form ? "Connect Jira" : "Jira"} onClose={onClose}>
      {form ? <Connect client={client} jira={jira} onDone={() => setForm(false)} /> : <Connected client={client} jira={jira} onOther={() => setForm(true)} onClose={onClose} />}
    </Dialog>
  );
}

function Connect({ client, jira, onDone }: { client: WsClient; jira: JiraView; onDone: () => void }) {
  const [site, setSite] = useState(jira.site ?? "");
  const [email, setEmail] = useState(jira.email ?? "");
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
      await client.request("jira.connect", { site, email, token });
      setToken("");
      onDone();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  const field = "flex flex-col gap-1.5 text-sm text-quiet";
  return (
    <form onSubmit={submit} className="flex flex-col gap-4 p-4">
      <label className={field}>
        Address of your Jira
        <TextField autoFocus={site === ""} value={site} onChange={(e) => setSite(e.target.value)} placeholder="yourteam.atlassian.net" spellCheck={false} autoComplete="off" />
      </label>
      <label className={field}>
        Email you sign in with
        <TextField type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      </label>
      <label className={field}>
        API token
        <TextField type="password" autoFocus={site !== ""} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
      </label>
      <p className="text-sm text-quiet">
        Make a token on{" "}
        <a href={TOKENS} target="_blank" rel="noopener noreferrer" className="text-accent underline">
          your Atlassian account page
        </a>{" "}
        and paste it here. It is kept encrypted on this computer. Nothing is written in Jira without your click.
      </p>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" look="main" className="self-end" disabled={busy || site.trim() === "" || email.trim() === "" || token.trim() === ""}>
        {busy ? "Trying it…" : "Connect"}
      </Button>
    </form>
  );
}

function Connected({ client, jira, onOther, onClose }: { client: WsClient; jira: JiraView; onOther: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState<"check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const now = useNow();
  const run = async (what: "check") => {
    setBusy(what);
    setError(null);
    try {
      await client.request("jira.check", {});
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };
  const { text, bad } = JIRA_STATE[jira.state];
  return (
    <div className="flex flex-col gap-4 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 [overflow-wrap:anywhere]">
        <dt className="text-quiet">Address</dt>
        <dd>{jira.site}</dd>
        <dt className="text-quiet">You</dt>
        <dd>
          {jira.name} <span className="text-quiet">{jira.email}</span>
        </dd>
        <dt className="text-quiet">State</dt>
        <dd role="status" className={bad ? "text-ask" : ""}>
          {bad ? text : "Works"}
          {jira.checkedAt && <span className="text-quiet"> · tried {age(jira.checkedAt, now)}</span>}
        </dd>
      </dl>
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
        <Confirm title="Disconnect Jira?" yes="Disconnect" work={() => client.request("jira.disconnect", {})} then={onClose} onClose={() => setLeaving(false)}>
          The token is removed from this computer, and your tickets no longer show under Automations. Chats and Jira itself stay as they are.
        </Confirm>
      )}
    </div>
  );
}
