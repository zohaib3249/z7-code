import { type ReactNode, useEffect } from "react";
import type { ComputerUse, ComputerView } from "../../../../shared/computer.ts";
import { sizeText } from "../../logic/artifacts.ts";
import { biggest, diskText, memoryText, partName, percentText, restOf } from "../../logic/computer.ts";
import { chatHref } from "../../logic/route.ts";
import { memoryText as inGigabytes } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Row, Section } from "./bits.tsx";

const EVERY_MS = 3000;
const OURS = "bg-accent";
const REST = "bg-quiet/45";

/** What is in use now: the whole computer with the part of Z7 Code in it, and then what that part is made of. */
export function UseSections({ client, now, onCopies }: { client: WsClient; now: ComputerView | null; onCopies: () => void }) {
  const { data: u, error, refresh } = useAnswer(client, "computer.use", {}, []);
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), EVERY_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  if (!u)
    return (
      <Section title="In use now">
        <Row title={error ? "It could not be read" : "Looking…"} below={<ErrorText>{error}</ErrorText>} />
      </Section>
    );
  const disk = u.disk?.ours;
  const memory = now?.memory ? memoryText(now.memory) : null;
  const free = now?.disk ? diskText(now.disk) : null;
  return (
    <>
      <Section title="In use now" about="This whole computer, and how much of it is Z7 Code.">
        <div className="flex gap-5 py-2.5 text-sm text-quiet">
          <Key color={OURS}>Z7 Code</Key>
          <Key color={REST}>Everything else</Key>
        </div>
        <Resource name="Processor" all={percentText(u.cpu.all)} ours={percentText(u.cpu.ours)} rest={percentText(restOf(u.cpu.all, u.cpu.ours))} part={u.cpu.ours} whole={u.cpu.all} />
        <Resource
          name="Memory"
          all={`${inGigabytes(u.memory.used)} of ${inGigabytes(u.memory.total)}`}
          ours={inGigabytes(u.memory.ours)}
          rest={inGigabytes(restOf(u.memory.used, u.memory.ours))}
          part={(u.memory.ours / u.memory.total) * 100}
          whole={(u.memory.used / u.memory.total) * 100}
          note={memory && now?.memory !== "ok" ? memory : null}
        />
        {u.disk && (
          <Resource
            name="Disk"
            all={`${sizeText(u.disk.used)} of ${sizeText(u.disk.total)}`}
            ours={disk ? sizeText(disk.copies + disk.data) : "measuring…"}
            rest={disk ? sizeText(restOf(u.disk.used, disk.copies + disk.data)) : null}
            part={disk ? ((disk.copies + disk.data) / u.disk.total) * 100 : 0}
            whole={(u.disk.used / u.disk.total) * 100}
            note={free}
          >
            {now?.disk && now.disk.level !== "ok" && (
              <>
                <Biggest client={client} />
                <Button look="quiet" className="-ml-3" onClick={onCopies}>
                  Show copies of repos
                </Button>
              </>
            )}
          </Resource>
        )}
      </Section>
      <Section title="What Z7 Code uses" about="Each agent counts with all it started, like tests and tools.">
        <Parts of={u} />
      </Section>
    </>
  );
}

const Key = ({ color, children }: { color: string; children: string }) => (
  <span className="flex items-center gap-2">
    <span className={`size-2 rounded-[2px] ${color}`} />
    {children}
  </span>
);

function Resource({ name, all, ours, rest, part, whole, note = null, children }: { name: string; all: string; ours: string; rest: string | null; part: number; whole: number; note?: { text: string; bad: boolean } | null; children?: ReactNode }) {
  return (
    <div className="border-t border-line py-3">
      <div className="flex items-baseline justify-between gap-4">
        <p>{name}</p>
        <p className="tabular-nums">{all}</p>
      </div>
      <div role="img" aria-label={`${name}: ${all} in use, of that ${ours} by Z7 Code`} className="my-2 flex h-2 gap-0.5 overflow-hidden rounded-sm bg-hover">
        {part > 0 && <span className={`min-w-1 shrink-0 ${OURS}`} style={{ width: `${Math.min(100, part)}%` }} />}
        <span className={REST} style={{ width: `${Math.max(0, Math.min(100, whole) - part)}%` }} />
      </div>
      <p className="text-sm text-quiet tabular-nums">
        Z7 Code {ours}
        {rest !== null && `, everything else ${rest}`}
      </p>
      {note && <p className={`text-sm ${note.bad ? "text-ask" : "text-quiet"}`}>{note.text}</p>}
      {children}
    </div>
  );
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_4.5rem_5rem] items-baseline gap-x-3";

function Parts({ of: { parts, disk } }: { of: ComputerUse }) {
  return (
    <div className="text-sm">
      <div className={`${COLUMNS} py-2.5 text-quiet`}>
        <span />
        <span className="text-right">Processor</span>
        <span className="text-right">Memory</span>
      </div>
      {parts.map((p) => (
        <div key={p.chat?.id ?? p.kind} className={`${COLUMNS} border-t border-line py-2.5`}>
          {p.chat ? (
            <a href={chatHref(p.chat.id)} title={p.chat.title} className="truncate hover:underline">
              <span className="text-quiet">Agent in </span>
              {p.chat.title}
            </a>
          ) : (
            <span className="truncate">{partName(p.kind)}</span>
          )}
          <span className="text-right tabular-nums">{percentText(p.cpu)}</span>
          <span className="text-right tabular-nums">{inGigabytes(p.memory)}</span>
        </div>
      ))}
      <div className={`${COLUMNS} mt-3 border-t border-line py-2.5 text-quiet`}>
        <span />
        <span />
        <span className="text-right">Disk</span>
      </div>
      {(
        [
          ["Copies of repos", disk?.ours?.copies],
          ["Chats, backups and settings", disk?.ours?.data],
        ] as const
      ).map(([name, bytes]) => (
        <div key={name} className={`${COLUMNS} border-t border-line py-2.5`}>
          <span className="col-span-2 truncate">{name}</span>
          <span className="text-right tabular-nums">{bytes === undefined ? "…" : sizeText(bytes)}</span>
        </div>
      ))}
    </div>
  );
}

function Biggest({ client }: { client: WsClient }) {
  const { data } = useAnswer(client, "copies.list", {}, ["copies"]);
  if (!data) return null;
  const rows = biggest(data.copies);
  if (rows.length === 0) return <p className="mt-1.5 text-sm text-quiet">{data.measuring ? "Measuring the copies of repos…" : "No copy of a repo can go right now. Emptying the Trash and Downloads helps."}</p>;
  return (
    <div className="mt-1.5 text-sm">
      <p className="text-quiet">Copies no agent needs now that take the most:</p>
      <ul>
        {rows.map((c) => (
          <li key={c.path} className="flex justify-between gap-4 pt-0.5">
            <span className="min-w-0 truncate">
              {c.repo}, {c.chats[0]?.title ?? c.branch ?? "no chat uses it"}
            </span>
            <span className="shrink-0 tabular-nums">{sizeText(c.bytes!)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
