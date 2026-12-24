import { useEffect, useMemo, useState } from "react";
import { plainError } from "../logic/errors.ts";
import { takeNew } from "../logic/notices.ts";
import { chatHref, HREF } from "../logic/route.ts";
import type { ShellData } from "../rpc/shellStore.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, ErrorText } from "./bits.tsx";
import { goTo, useAnswer } from "./hooks.ts";

export type Allowed = "granted" | "denied" | "default" | "missing";
export const allowed = (): Allowed => ("Notification" in window ? Notification.permission : "missing");

/** Asks the browser, then keeps the answer. Returns what went wrong. */
export async function turnOnNotices(client: WsClient): Promise<string | null> {
  if (allowed() === "missing") return "This browser has no notices. Use another one, like Chrome, Safari or Firefox.";
  const answer = await Notification.requestPermission();
  if (answer === "denied") return "The browser blocks notices for this page. Allow them in the browser's settings for this address, then try again.";
  if (answer !== "granted") return "The browser did not get an answer. Try again and choose Allow.";
  await client.request("settings.update", { patch: { notices: "on" } });
  return null;
}

/** A tab that is being looked at speaks first, so nothing is told about what the user sees. */
const HIDDEN_WAIT_MS = 800;

/** Browser notices for what needs the user and for long jobs that are over; and the one time we ask for them. */
export function Notices({ client, data, setting }: { client: WsClient; data: ShellData | null; setting: "ask" | "on" | "off" | undefined }) {
  const on = setting === "on";
  const states = useMemo(() => (data?.threads ?? []).map((t) => `${t.id}${t.runState}`).join(), [data]);
  const { data: answer, refresh } = useAnswer(client, "notices.list", {}, ["decisions", "settings"]);
  useEffect(refresh, [states, refresh]);
  const notices = answer?.notices;
  useEffect(() => {
    if (!notices) return;
    const look = () => document.visibilityState === "visible" && document.hasFocus();
    const timer = setTimeout(
      () => {
        const tell = () => {
          const fresh = takeNew(localStorage, notices);
          if (!on || look() || allowed() !== "granted") return;
          for (const n of fresh) {
            const shown = new Notification(n.title, { body: n.text, tag: n.id });
            shown.onclick = () => {
              window.focus();
              goTo("page" in n.open ? HREF[n.open.page] : "threadId" in n.open ? chatHref(n.open.threadId) : `${HREF.inbox}/${encodeURIComponent(n.open.decisionId)}`);
              shown.close();
            };
          }
        };
        // One tab at a time, so two never tell the same.
        if (navigator.locks) void navigator.locks.request("z7:notices", tell);
        else tell();
      },
      look() ? 0 : HIDDEN_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [notices, on]);

  // Not before there is something to be told about.
  if (setting !== "ask" || !data || data.threads.length === 0 || allowed() === "missing") return null;
  return <Ask client={client} />;
}

function Ask({ client }: { client: WsClient }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setError(await work().catch(plainError));
    setBusy(false);
  };
  return (
    <section aria-label="Notices" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-card px-4 py-2 text-sm">
      <div className="flex-[1_1_260px]">
        <p>Tell you through the browser when an agent needs you or a long job is finished? Only while you look at something else.</p>
        <ErrorText>{error}</ErrorText>
      </div>
      <div className="flex gap-2">
        <Button look="quiet" disabled={busy} onClick={() => void answer(async () => (await client.request("settings.update", { patch: { notices: "off" } }), null))}>
          No thanks
        </Button>
        <Button disabled={busy} onClick={() => void answer(() => turnOnNotices(client))}>
          Turn on
        </Button>
      </div>
    </section>
  );
}
