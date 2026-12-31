import { useRef, useState } from "react";
import { accountName, type AccountView, MAIN_ACCOUNT } from "../../../shared/accounts.ts";
import { PROVIDERS, type ProviderId, setUpKey } from "../../../shared/providers.ts";
import { rememberAccount } from "../logic/lastAccount.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, Dialog, ErrorText, Menu, TextField } from "./bits.tsx";
import { sizeFor } from "./code/termSize.ts";
import { useAction, useAnswer } from "./hooks.ts";
import { Icon } from "./icons.tsx";
import { later } from "./later.tsx";

/** Big, and only needed to sign in. */
const Shell = later(() => import("./code/Terminals.tsx").then((m) => m.Shell));

/** The others have no way to be told where another sign-in is. */
export const hasAccounts = (id: ProviderId) => id !== "cursor" && id !== "antigravity" && id !== "grok";

const useAccounts = (client: WsClient, provider: ProviderId) => useAnswer(client, "accounts.list", hasAccounts(provider) ? { provider } : null, ["providers", "limits", "settings"]);
const SHORT: Record<string, string> = { five_hour: "5 h", seven_day: "Week" };
const usedText = (a: AccountView) => a.used.filter((w) => w.id in SHORT).map((w) => `${SHORT[w.id]} ${Math.round(w.percent)}%`).join(" · ");

/** Which account the chat uses, once there is more than one. */
export function AccountPick({ client, provider, account, onPick }: { client: WsClient; provider: ProviderId; account: string | null; onPick: (account: string | null) => void }) {
  const all = useAccounts(client, provider).data?.accounts ?? [];
  if (all.length < 2) return null;
  const now = all.find((a) => a.id === account) ?? all.find((a) => a.usual);
  return (
    <div className="border-t border-line p-1">
      <p className="px-2 pt-1 pb-1 text-xs text-quiet">Account</p>
      <div role="group" aria-label="Account" className="max-h-40 overflow-y-auto">
        {all.map((a) => (
          <button key={a.id} type="button" aria-pressed={a === now} disabled={a.state === "signed-out"} onClick={() => onPick(a.usual ? null : a.id)} className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover disabled:opacity-50 pointer-coarse:min-h-10 ${a === now ? "bg-picked" : ""}`}>
            <span className="min-w-0 flex-1 truncate" title={a.who ?? undefined}>{accountName(a)}</span>
            <span className="shrink-0 text-xs text-quiet tabular-nums">{a.state === "signed-out" ? "Not signed in" : usedText(a)}</span>
            {a === now && <Icon name="check" size={14} className="shrink-0" />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** All accounts of a program, in the settings. */
export function AccountsOf({ client, provider }: { client: WsClient; provider: ProviderId }) {
  const list = useAccounts(client, provider);
  const run = useAction({ again: true });
  const [says, setSays] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  if (!hasAccounts(provider) || !list.data?.accounts) return null;
  const { accounts, found } = list.data;
  const name = PROVIDERS[provider];
  const busy = run.phase !== "ready";
  const signIn = (account: string) => client.request("providers.setUp", { id: provider, what: "sign-in", account, ...sizeFor(box.current) });
  return (
    <section ref={box} aria-label={`Accounts of ${name}`} className="flex flex-col gap-2 text-sm">
      <p>
        Accounts <span className="text-quiet">{accounts.length > 1 && "The one you pick is used by every chat that has no account of its own."}</span>
      </p>
      <ul className="divide-y divide-line rounded-md border border-line">
        {accounts.map((a) => (
          <Row key={a.id} client={client} provider={provider} account={a} same={accounts.some((o) => o !== a && o.who !== null && o.who === a.who)} single={accounts.length === 1} signIn={() => signIn(a.id)} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void run.run(async () => void (setSays(null), await signIn((await client.request("accounts.add", { provider })).id)))}>
          Add account
        </Button>
        {found > 0 && (
          <Button
            disabled={busy}
            onClick={() =>
              void run.run(async () => {
                const { brought, failed } = await client.request("accounts.bringOver", {});
                setSays([brought > 0 ? `${brought === 1 ? "1 account is" : `${brought} accounts are`} here now. From now on switch here, not with claude-account: used in both places, one can sign the other out.` : "", failed.length > 0 ? `${failed.join(", ")} ${failed.length === 1 ? "is" : "are"} here too, but Claude no longer takes the saved sign-in: it was used in another place since. Press Sign in beside the name.` : ""].filter(Boolean).join(" "));
              })
            }
          >
            Bring over {found === 1 ? "1 account" : `${found} accounts`} from claude-account
          </Button>
        )}
      </div>
      {says && <p role="status" className="text-quiet">{says}</p>}
      <ErrorText>{run.error ?? list.error}</ErrorText>
    </section>
  );
}

function Row({ client, provider, account: a, same, single, signIn }: { client: WsClient; provider: ProviderId; account: AccountView; /** Somebody signed in twice with it. */ same: boolean; single: boolean; signIn: () => Promise<unknown> }) {
  const run = useAction({ again: true });
  const [doing, setDoing] = useState<"rename" | "remove" | null>(null);
  const [name, setName] = useState("");
  const of = { provider, id: a.id };
  const title = accountName(a);
  const about = [a.name !== null || a.id === MAIN_ACCOUNT ? a.who : null, a.id === MAIN_ACCOUNT ? "this computer’s own sign-in" : null, a.state === "looking" ? "checking…" : a.state === "signed-out" ? "not signed in" : null, usedText(a) || null, a.kept !== null ? "sign-in backed up" : null].filter((s) => s !== null && s !== title);
  return (
    <li className="flex flex-col gap-2 px-3 py-2">
      <div className="flex items-center gap-3">
        {!single && <input type="radio" name={`account-${provider}`} aria-label={`Use ${title} for chats`} checked={a.usual} disabled={run.phase !== "ready" || a.state === "signed-out"} onChange={() => void run.run(async () => (await client.request("accounts.use", of), rememberAccount(provider, null)))} className="size-4 shrink-0 accent-main" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{title}</span>
          {about.length > 0 && <span className="block text-xs text-quiet [overflow-wrap:anywhere]">{about.join(" · ")}</span>}
          {same && <span className="block text-xs text-ask">This is the same account as another one here. Remove one, then add the other account.</span>}
        </span>
        {a.canPutBack && <Button disabled={run.phase !== "ready"} onClick={() => void run.run(() => client.request("accounts.putBack", of))}>Use the backup</Button>}
        {a.state === "signed-out" && !a.canPutBack && <Button look="main" disabled={run.phase !== "ready"} onClick={() => void run.run(signIn)}>Sign in</Button>}
        <Menu
          label={`More for ${title}`}
          items={[
            { text: "Rename", onPick: () => (setName(a.name ?? ""), setDoing("rename")) },
            { text: "Sign in again", onPick: () => void run.run(signIn) },
            ...(a.id === MAIN_ACCOUNT ? [] : [{ text: "Remove", onPick: () => setDoing("remove") }]),
          ]}
        />
      </div>
      {doing === "rename" && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run.run(async () => void (await client.request("accounts.rename", { ...of, name }), setDoing(null)));
          }}
        >
          <TextField autoFocus aria-label="Name of the account" placeholder={a.who ?? "For example: Work"} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-[1_1_180px]" />
          <Button type="submit" look="main" disabled={run.phase !== "ready"}>Save</Button>
          <Button look="quiet" onClick={() => setDoing(null)}>Cancel</Button>
        </form>
      )}
      {doing === "remove" && (
        <Dialog title={`Remove ${title}?`} onClose={() => setDoing(null)}>
          <p>You are signed out of it here and its backup is deleted. Its chats stay, and use the account you picked for all chats.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setDoing(null)}>Cancel</Button>
            <Button look="main" disabled={run.phase !== "ready"} onClick={() => void run.run(() => client.request("accounts.remove", of)).then(() => setDoing(null))}>Remove</Button>
          </div>
        </Dialog>
      )}
      <SetUpTerminal client={client} of={setUpKey(provider, a.id)} hint={`Pick the account you want in the browser. If it takes another one by itself, sign out of that one there first.`} />
      <ErrorText>{run.error}</ErrorText>
    </li>
  );
}

/** What is being installed or signed in to, while it goes on. */
export function SetUpTerminal({ client, of, hint }: { client: WsClient; of: string; hint?: string }) {
  const run = useAction({ again: true });
  const list = useAnswer(client, "terminal.list", { threadId: of }, ["terminals"]);
  const terminal = list.data?.terminals[0];
  if (!terminal) return null;
  const close = () => void run.run(async () => void (await client.request("terminal.close", { threadId: of, id: terminal.id }), list.refresh()));
  return (
    <div className="overflow-hidden rounded-md border border-line bg-page">
      {hint && <p className="border-b border-line px-3 py-1.5 text-quiet">{hint}</p>}
      <div className="flex h-64 flex-col">
        <Shell key={terminal.id} threadId={of} id={terminal.id} shown gone={list.refresh} onEnd={list.refresh} over="This did not work. Read why below, then try again." />
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-line px-3 py-1.5">
        <p className="text-quiet">{terminal.over ? "It has ended." : "When it is finished, this closes by itself."}</p>
        <Button disabled={run.phase !== "ready"} onClick={close}>
          {terminal.over ? "Close" : "Done"}
        </Button>
      </div>
      <ErrorText>{run.error}</ErrorText>
    </div>
  );
}
