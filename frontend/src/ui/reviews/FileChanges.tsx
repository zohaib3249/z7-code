import type { ReactNode } from "react";
import type { CodePlace, DecisionKinds } from "../../../../shared/protocol.ts";
import { placeWords, spotHref } from "../../logic/reviews.ts";
import { visible } from "../../logic/tools.ts";
import { Link } from "../bits.tsx";
import { PlusMinus } from "../chat/Changed.tsx";

export type ReviewComment = DecisionKinds["review"]["details"]["comments"][number];

/** "limits.ts, line 41". Leads to the line in the changes. */
export const Place = ({ path, line = null, place = line === null ? null : { side: "now", line, from: null } }: { path: string; line?: number | null; place?: CodePlace | null }) => (
  <Link href={spotHref(location.pathname, path, place)} className="max-w-full self-start font-mono text-sm text-accent [overflow-wrap:anywhere] hover:underline">
    {path}
    {place && `, ${placeWords(place)}`}
  </Link>
);

/** One changed file with what it is for. Leads to its changes. */
export function FileRow({ file, comments }: { file: { path: string; text: string; plus: number; minus: number }; comments: number }) {
  const slash = file.path.lastIndexOf("/") + 1;
  return (
    <li className="border-line not-first:border-t">
      <Link href={spotHref(location.pathname, file.path)} className="flex w-full items-start gap-2.5 px-3 py-2.5 hover:bg-hover">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-mono text-sm [overflow-wrap:anywhere]">
            <span className="text-quiet">{file.path.slice(0, slash)}</span>
            {file.path.slice(slash)}
          </span>
          {file.text && <span className="text-sm text-quiet [overflow-wrap:anywhere]">{visible(file.text.replaceAll("`", ""))}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5">
          <PlusMinus plus={file.plus} minus={file.minus} />
          {comments > 0 && <span className="text-xs text-ask">{comments === 1 ? "1 comment" : `${comments} comments`}</span>}
        </span>
      </Link>
    </li>
  );
}

export const Files = ({ children }: { children: ReactNode }) => <ul className="overflow-hidden rounded-lg border border-line bg-card">{children}</ul>;
