import { useLayoutEffect, useRef, type ReactNode } from "react";
import Markdown from "react-markdown";
import type { PullAbout } from "../../../../shared/protocol.ts";
import { markdownOptions } from "../../logic/markdown.ts";
import { many, readable } from "../../logic/pull.ts";
import { CHECKS, type Spot, spotHref } from "../../logic/reviews.ts";
import { visible } from "../../logic/tools.ts";
import { Link, Pill } from "../bits.tsx";
import { PlusMinus } from "../chat/Changed.tsx";
import { Outside } from "../inbox/parts.tsx";
import type { PullLook } from "./pullLook.ts";

/** What Claude or the author wrote, with its lists, names of code and links. `exact` = not from GitHub, so signs like <p> are meant. */
export const Said = ({ children, className = "text-base", exact = false }: { children: string; className?: string; exact?: boolean }) => (
  <div className={`prose-chat min-w-0 [&_p]:whitespace-pre-line ${className}`}>
    <Markdown {...markdownOptions}>{visible(exact ? children : readable(children))}</Markdown>
  </div>
);

const Branch = ({ children }: { children: string }) => <span className="font-mono text-sm text-ink [overflow-wrap:anywhere]">{children}</span>;

/** What it is, who made it, from which branch into which, and its checks. */
export function Head({ title, author, repo, number, url, branch, about, own }: { title: string; author: string; repo: string; number: number; url: string | null; branch: string | undefined; about: PullAbout | null; own: boolean }) {
  const from = about?.branch ?? branch;
  return (
    <header className="flex flex-col gap-2">
      <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(title)}</h2>
      <p className="text-quiet [overflow-wrap:anywhere]">
        {own ? "Your own pull request" : `By ${author}`}, {repo} {number}
        {from && (
          <>
            . From <Branch>{from}</Branch>
            {about && (
              <>
                {" "}
                into <Branch>{about.base}</Branch>
              </>
            )}
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        {about?.checks && <Pill tone={CHECKS[about.checks].tone}>{CHECKS[about.checks].words}</Pill>}
        {about?.draft && <Pill tone="quiet">Still a draft</Pill>}
        {about?.fork && <Pill tone="quiet">From {author}’s copy of the repo</Pill>}
        <Outside url={url}>Open on GitHub</Outside>
      </div>
    </header>
  );
}

/** What is known about it, or its code. */
export function PullTabs({ first, look, spot }: { first: string; look: PullLook; spot: Spot | null }) {
  const bar = useRef<HTMLElement>(null);
  const before = useRef(spot === null);
  useLayoutEffect(() => {
    // Far down in one of them, the other would open somewhere in its middle.
    if (before.current !== (spot === null) && !spot?.path) bar.current?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);
    before.current = spot === null;
  }, [spot]);
  const { shown } = look;
  return (
    <nav ref={bar} aria-label="Parts of the pull request" className="tabs">
      <Link href={location.pathname} aria-current={spot === null ? "page" : undefined}>
        {first}
      </Link>
      <Link href={spotHref(location.pathname)} aria-current={spot !== null ? "page" : undefined}>
        Changes
        {shown && (
          <>
            <span className="text-quiet">{many(shown.files.length, "file")}</span>
            <PlusMinus plus={shown.plus} minus={shown.minus} />
          </>
        )}
      </Link>
    </nav>
  );
}

/** The page of one pull request, with what can be done at its end, always in sight. */
export function Frame({ children, bar, wide = false }: { children: ReactNode; bar?: ReactNode; /** For code. */ wide?: boolean }) {
  const width = wide ? "max-w-[1240px]" : "max-w-[820px]";
  return (
    <div className="flex min-h-full flex-col">
      <div className={`mx-auto flex w-full ${width} flex-1 flex-col gap-7 px-4 pt-4 pb-8 md:px-6 md:pt-8`}>{children}</div>
      {bar && (
        <div className="sticky bottom-0 z-10 border-t border-line bg-page">
          <div className={`@container mx-auto flex w-full ${width} flex-col gap-2 px-4 py-3 md:px-6`}>{bar}</div>
        </div>
      )}
    </div>
  );
}
