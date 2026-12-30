import { settingsHref } from "../logic/settingsPages.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Link } from "./bits.tsx";
import { useAnswer } from "./hooks.ts";

/** What the user opened for all agents in Settings. */
export function useFree(client: WsClient): "all" | "passwords" | null {
  const s = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings;
  return s?.allowAll ? "all" : s?.seeSecrets ? "passwords" : null;
}

/** In sight wherever something is written to an agent, as long as they are held back less than usual or don't ask. */
export function FreeMark({ client }: { client: WsClient }) {
  const free = useFree(client);
  const quiet = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings.noQuestions === true;
  const words = [free === "all" ? "Agents may do everything" : free === "passwords" ? "Agents may see passwords" : null, quiet ? "Agents don’t ask questions" : null].filter((w) => w !== null);
  return words.map((w) => (
    <Link key={w} href={settingsHref("general")} title="Change it in Settings" className="text-ask underline underline-offset-2">
      {w}
    </Link>
  ));
}

/** On a page about what agents may do, when that does not count now. */
export function FreeNote({ client, children }: { client: WsClient; children: string }) {
  if (useFree(client) !== "all") return null;
  return (
    <div role="status" className="rounded-lg border border-ask px-4 py-3">
      <p className="text-ask">Agents may do everything right now.</p>
      <p className="pt-0.5 text-sm">
        {children}{" "}
        <Link href={settingsHref("general")} className="underline underline-offset-2">
          Change it in Settings
        </Link>
      </p>
    </div>
  );
}
