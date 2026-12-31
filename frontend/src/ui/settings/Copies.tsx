import { useState } from "react";
import type { CopiesDays, CopyRow } from "../../../../shared/protocol.ts";
import { sizeText } from "../../logic/artifacts.ts";
import { byRepo, isSafe, removalText, stayText, totalOf } from "../../logic/copies.ts";
import { dayText } from "../../logic/day.ts";
import { plainError } from "../../logic/errors.ts";
import { chatHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";
import { Button, Dialog, ErrorText, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { useSearched } from "../long.tsx";
import { Select } from "../Select.tsx";
import { Row, useSave } from "./bits.tsx";

const DAYS: { value: `${CopiesDays}`; label: string }[] = [
  { value: "0", label: "Never" },
  { value: "3", label: "3 days" },
  { value: "7", label: "7 days" },
  { value: "14", label: "14 days" },
  { value: "30", label: "30 days" },
];
const many = (n: number) => `${n} ${n === 1 ? "copy" : "copies"}`;
const useCopies = (client: WsClient) => useAnswer(client, "copies.list", {}, ["copies", "settings"]);

/** The two rows about copies: how much there is, and when they go by themselves. */
export function CopiesRows({ client, days, onShow }: { client: WsClient; days: CopiesDays; onShow: () => void }) {
  const { data, error } = useCopies(client);
  const saver = useSave(client);
  const total = data && totalOf(data.copies);
  return (
    <>
      <Row title="Copies of repos" about={!data ? (error ? "" : "Looking…") : data.copies.length === 0 ? "None at the moment" : `${many(data.copies.length)} · ${total === null ? "measuring…" : sizeText(total!)}`} below={<ErrorText>{error}</ErrorText>}>
        <Button look="quiet" className="-mr-3" aria-label="Show the copies of repos" onClick={onShow}>
          Show
        </Button>
      </Row>
      <Row title="Remove copies nobody used for" about="Only when everything in them is committed and sent, and nobody needs them. Branches and chats stay" below={saver.says}>
        <Select aria-label="Remove copies nobody used for" className="text-sm" value={`${days}` as const} disabled={saver.busy} onPick={(v) => void saver.save({ copiesDays: Number(v) as CopiesDays })} options={DAYS} />
      </Row>
    </>
  );
}

export function CopiesDialog({ client, onClose }: { client: WsClient; onClose: () => void }) {
  const { data, error, refresh } = useCopies(client);
  const [asked, setAsked] = useState<CopyRow | null>(null);
  const about = asked && removalText(asked);
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Why one stayed, below it. */
  const [stayed, setStayed] = useState<Record<string, string>>({});
  const copies = data?.copies ?? [];
  const list = useSearched(byRepo(copies).flatMap((r) => r.copies), (c) => `${c.repo} ${c.branch ?? ""} ${c.path} ${c.chats.map((t) => t.title).join(" ")}`, "Search by repo, branch or chat");
  const safe = copies.filter(isSafe);
  const total = totalOf(copies);
  const remove = async (which: CopyRow[]) => {
    setBusy(which.map((c) => c.path));
    setSaid(null);
    setProblem(null);
    setStayed({});
    try {
      const r = await client.request("copies.remove", { copies: which.map(({ path, seen }) => ({ path, seen })) });
      setStayed(Object.fromEntries(r.stayed.map((s) => [s.path, s.why])));
      if (r.removed > 0) setSaid(`${many(r.removed)} removed.${r.stayed.length > 0 ? ` ${many(r.stayed.length)} stayed, see below.` : ""}`);
    } catch (err) {
      setProblem(plainError(err));
    }
    refresh();
    setBusy([]);
  };
  return (
    <Dialog title="Copies of repos" onClose={onClose} className="max-h-[86dvh] w-[min(44rem,94vw)]!">
      <div className="flex flex-col gap-4 overflow-y-auto p-4">
        <p className="text-sm text-quiet">Each branch an agent works on has its own copy of the repo. When you remove one, its branch and chats stay, and it is made again when you write in one of them.</p>
        <ErrorText>{error ?? problem}</ErrorText>
        {!data && !error && <p className="text-quiet">Looking…</p>}
        {data && (
          <div className="flex flex-wrap items-center gap-3">
            <p className="flex-[1_1_180px] font-medium">
              {copies.length === 0 ? "There are no copies" : many(copies.length)}
              {copies.length > 0 && <span className="font-normal text-quiet"> · {total === null ? "measuring…" : `${sizeText(total)}${data.measuring ? " so far" : ""}`}</span>}
            </p>
            {safe.length > 0 && (
              <Button disabled={busy.length > 0} onClick={() => void remove(safe)}>
                {busy.length > 0 ? "Removing…" : `Remove all that are safe to remove (${safe.length})`}
              </Button>
            )}
          </div>
        )}
        {said && (
          <p role="status" className="text-sm text-good">
            {said}
          </p>
        )}
        {list.find && <div>{list.find}</div>}
        {copies.length > 0 && list.found.length === 0 && <p className="text-quiet">No copy has these words.</p>}
        {byRepo(list.shown).map((r) => (
          <section key={r.id} aria-label={r.repo}>
            <h3 className="mb-1 text-sm font-medium">{r.repo}</h3>
            <ul>
              {r.copies.map((c) => (
                <OneCopy key={c.path} copy={c} why={stayed[c.path] ?? null} busy={busy.includes(c.path)} locked={busy.length > 0} onAsk={() => setAsked(c)} onRemove={() => void remove([c])} />
              ))}
            </ul>
          </section>
        ))}
        {list.more}
      </div>
      {asked && about && (
        <Confirm title={`Remove the copy of ${nameOf(asked)}?`} yes={about.lost ? "Delete and remove" : "Remove"} work={() => remove([asked])} onClose={() => setAsked(null)}>
          {about.lost && <span className="text-bad">{about.lost} </span>}
          {about.rest}
        </Confirm>
      )}
    </Dialog>
  );
}

const nameOf = (c: CopyRow) => c.branch ?? c.path.split("/").at(-1)!;

function OneCopy({ copy: c, why, busy, locked, onAsk, onRemove }: { copy: CopyRow; why: string | null; busy: boolean; locked: boolean; onAsk: () => void; onRemove: () => void }) {
  const name = nameOf(c);
  return (
    <li className="border-t border-line py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 text-sm text-quiet [overflow-wrap:anywhere]">
          <p className="font-mono text-ink">{name}</p>
          <p>
            {c.chats.length === 0
              ? "No chat uses it"
              : c.chats.map((t, i) => (
                  <span key={t.id}>
                    {i > 0 && ", "}
                    <Link href={chatHref(t.id)} className="underline decoration-line underline-offset-2 hover:decoration-current">
                      {t.title}
                    </Link>
                    {t.archived && " (archived)"}
                  </span>
                ))}
          </p>
          <p>
            {c.gone ? "Its folder was deleted already" : c.bytes === null ? "Measuring…" : sizeText(c.bytes)}
            {c.lastUsed && ` · last used ${lastUsed(c.lastUsed)}`}
            {c.shares && " · Uses the packages of your folder"}
          </p>
          {c.stays.length > 0 && <p className="text-ask">{c.stays.map(stayText).join(" · ")}</p>}
        </div>
        <Button look="quiet" className="-mr-3" aria-label={`Remove the copy of ${name}`} disabled={locked || c.busy} onClick={() => (removalText(c) ? onAsk() : onRemove())}>
          {busy ? "Removing…" : "Remove"}
        </Button>
      </div>
      <ErrorText>{why}</ErrorText>
    </li>
  );
}

/** "today", "on Monday", "on 12 December". */
function lastUsed(at: string): string {
  const day = dayText(at);
  return day === "today" || day === "yesterday" ? day : `on ${day}`;
}
