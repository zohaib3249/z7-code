import { useEffect, useState } from "react";
import type { MessageHit } from "../../../shared/protocol.ts";
import { plainError } from "../logic/errors.ts";
import { marked } from "../logic/found.ts";
import { messageHref } from "../logic/route.ts";
import { shortAge } from "../logic/sidebar.ts";
import type { WsClient } from "../rpc/socket.ts";
import { ErrorText, Link } from "./bits.tsx";
import { useNow } from "./hooks.ts";

const WAIT_MS = 200;

/** Below the names that fit: the chats in which it was said. */
export function SaidHits({ client, query }: { client: WsClient; query: string }) {
  const now = useNow();
  const words = query.trim();
  const [found, setFound] = useState<{ words: string; hits: MessageHit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const short = words.replace(/\s/g, "").length < 2;
  useEffect(() => {
    if (short) return setFound(null);
    let here = true;
    const timer = setTimeout(() => {
      client.request("chats.search", { text: words }).then(
        ({ hits }) => {
          if (!here) return;
          setFound({ words, hits });
          setError(null);
        },
        (err: unknown) => here && setError(plainError(err)),
      );
    }, WAIT_MS);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [client, words, short]);
  if (short) return null;
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!found) return null;
  return (
    <section aria-label="In messages">
      <h2 className="px-2 pt-2 pb-1 text-xs text-quiet">{found.hits.length === 0 ? "Nothing in messages" : "In messages"}</h2>
      <ul>
        {found.hits.map((h) => (
          <li key={h.threadId}>
            <Link href={messageHref(h.threadId, h.itemId)} title={`${h.repo ? `${h.repo}: ` : ""}${h.title}`} className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-sm hover:bg-hover">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{h.title}</span>
                <span className="ml-auto shrink-0 text-xs text-quiet">{shortAge(h.at, now)}</span>
              </span>
              <span className="line-clamp-2 text-xs text-quiet [overflow-wrap:anywhere]">
                {h.by === "you" ? "You: " : ""}
                {marked(h.text, found.words).map((p, i) => (p.hit ? <mark key={i} className="bg-transparent font-medium text-ink">{p.text}</mark> : p.text))}
              </span>
              {(h.more > 0 || h.archived || h.repo) && <span className="truncate text-xs text-quiet">{[h.repo, h.archived ? "Archived" : null, h.more > 0 ? `${h.more} more in this chat` : null].filter(Boolean).join(" · ")}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
