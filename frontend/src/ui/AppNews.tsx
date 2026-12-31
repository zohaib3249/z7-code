import { useState, type ReactNode } from "react";
import { settingsHref } from "../logic/settingsPages.ts";
import type { WsClient } from "../rpc/socket.ts";
import { ErrorText, IconButton } from "./bits.tsx";
import { useAction, useAnswer } from "./hooks.ts";
import { useSoon } from "./later.tsx";

const KEY = "z7:version-seen";

/** At the bottom of the left bar: what the app itself has to say, one thing at a time. */
export function AppNews({ client }: { client: WsClient }) {
  const soon = useSoon();
  const told = useAnswer(client, "backups.get", soon ? {} : null, ["backups"]).data?.told;
  const version = useAnswer(client, "version.get", soon ? {} : null, ["version"]).data;
  const [seen, setSeen] = useState(() => localStorage.getItem(KEY));
  const read = useAction({ again: true });
  if (told)
    return (
      <News label="Don’t show this again" onClose={() => void read.run(() => client.request("backups.forget", { what: "told" }))}>
        {told}
        <ErrorText>{read.error}</ErrorText>
      </News>
    );
  const newer = version?.newer;
  if (!newer || newer.version === seen) return null;
  return (
    <News
      label="Don’t show this version again"
      onClose={() => {
        localStorage.setItem(KEY, newer.version);
        setSeen(newer.version);
      }}
    >
      Z7 Code {newer.version} is out.{" "}
      {version.install !== null ? (
        <a href={settingsHref("general")} className="text-accent underline underline-offset-2">
          How to get it
        </a>
      ) : (
        <a href={newer.url} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
          {version.runs === "app" ? "Download" : "What is new"}
        </a>
      )}
    </News>
  );
}

const News = ({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) => (
  <div role="status" className="flex max-h-48 items-start gap-1 overflow-y-auto rounded-md bg-hover py-1.5 pr-1 pl-2.5 text-sm">
    <div className="min-w-0 flex-1 py-0.5 [overflow-wrap:anywhere]">{children}</div>
    <IconButton icon="close" label={label} className="size-7!" onClick={onClose} />
  </div>
);
