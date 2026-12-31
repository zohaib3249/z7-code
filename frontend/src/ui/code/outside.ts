import { useMemo } from "react";
import type { WsClient } from "../../rpc/socket.ts";
import { plainError } from "../../logic/errors.ts";
import type { MenuItem } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";

/** Files of the chat in the other programs of this computer. */
export interface Outside {
  /** The whole path on the computer. */
  full: (path: string) => string;
  /** "Show in Finder"; null = this page is on another computer or phone, where nobody would see it. */
  here: string | null;
  open: (paths: readonly string[], how: "show" | { app: string }) => Promise<void>;
  /** For the menu of one file or folder; `more` puts the programs to pick from in its place. */
  items: (path: string, more: (items: MenuItem[]) => void) => MenuItem[];
}

const SAME_COMPUTER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

export function useOutside(client: WsClient, threadId: string, say: (words: string, bad?: boolean) => void): Outside {
  const { data } = useAnswer(client, "outside.where", { threadId }, ["files"]);
  const root = data?.root ?? null;
  const show = SAME_COMPUTER ? (data?.show ?? null) : null;
  return useMemo(() => {
    const open: Outside["open"] = async (paths, how) => {
      try {
        await client.request("outside.open", { threadId, paths: [...paths], how });
      } catch (err) {
        say(plainError(err), true);
      }
    };
    return {
      full: (path) => (root === null ? path : path === "" ? root : `${root}/${path}`),
      here: show,
      open,
      items: (path, more) =>
        show === null
          ? []
          : [
              { text: show, onPick: () => void open([path], "show") },
              {
                text: "Open with…",
                onPick: () =>
                  void client.request("outside.apps", { threadId, path }).then(
                    ({ apps }) => (apps.length === 0 ? say("No program on this computer says it can open this.") : more(apps.map((a, i) => ({ id: a.app, text: i === 0 && a.usual ? `${a.name} (usual)` : a.name, onPick: () => void open([path], { app: a.app }) })))),
                    (err: unknown) => say(plainError(err), true),
                  ),
              },
            ],
    };
  }, [client, threadId, root, show, say]);
}
