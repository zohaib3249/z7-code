import { useMemo, useState } from "react";
import type { ArtifactKind, ArtifactRow } from "../../../../shared/protocol.ts";
import { readCsv } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Icon, type IconName } from "../icons.tsx";
import { useDark } from "./look.ts";
import { pictureAddress, usePicture } from "./pictures.ts";

export const KIND_ICON: Record<ArtifactKind, IconName> = { component: "ui", page: "code", document: "file", diagram: "flows", picture: "picture", table: "table", code: "terminal" };

/** How an artifact looks, small. Fills the box around it, which has to be `relative`. */
export function Small({ client, artifact: a }: { client: WsClient; artifact: ArtifactRow }) {
  const dark = useDark();
  const [box, setBox] = useState<HTMLElement | null>(null);
  usePicture(client, a, dark, box);
  const address = pictureAddress(a, dark);
  return (
    <div ref={setBox} aria-hidden className="absolute inset-0 overflow-hidden bg-page text-quiet">
      {address !== null ? (
        <img src={address} alt="" loading="lazy" className="size-full object-cover object-top" />
      ) : a.kind === "document" ? (
        <Lines start={a.start} />
      ) : a.kind === "code" ? (
        <pre className="p-3 font-mono text-[8px] leading-[1.6] whitespace-pre-wrap text-ink/75">{a.start}</pre>
      ) : a.kind === "table" ? (
        <Cells start={a.start} />
      ) : (
        <span className="flex size-full items-center justify-center bg-raised">
          <Icon name={KIND_ICON[a.kind]} size={34} />
        </span>
      )}
      {address === null && <span className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-page to-transparent" />}
    </div>
  );
}

/** The first lines of a document, without the signs of Markdown. */
function Lines({ start }: { start: string }) {
  return (
    <div className="flex flex-col gap-1 p-3.5 text-[8px] leading-[1.5] text-ink/75">
      {start
        .replace(/```[^]*?(```|$)/g, "")
        .split("\n")
        .filter((l) => /[\p{L}\p{N}]/u.test(l))
        .slice(0, 14)
        .map((l, i) => (
          <p key={i} className={/^#/.test(l) ? (i === 0 ? "text-sm leading-tight font-medium text-ink" : "pt-0.5 text-[10px] font-medium text-ink") : "line-clamp-2"}>
            {l.replace(/^[#>\s|*-]+/, "").replace(/\*\*|`|\|/g, " ")}
          </p>
        ))}
    </div>
  );
}

function Cells({ start }: { start: string }) {
  const rows = useMemo(() => readCsv(start).slice(0, 12), [start]);
  return (
    <div className="p-2 text-[8px] leading-none text-ink/75">
      {rows.map((r, i) => (
        <div key={i} className={`grid grid-cols-4 border-b border-line ${i === 0 ? "bg-raised font-medium" : ""}`}>
          {[0, 1, 2, 3].map((k) => (
            <span key={k} className="truncate px-1.5 py-1">
              {r[k]}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

export const KindMark = ({ kind, size = 15 }: { kind: ArtifactKind; size?: number }) => (
  <span aria-hidden className="inline-flex shrink-0 text-quiet">
    <Icon name={KIND_ICON[kind]} size={size} />
  </span>
);
