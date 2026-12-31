import { useEffect, useState, type ReactNode } from "react";
import type { ClaudeSessionLine } from "../../../shared/protocol.ts";
import { bringingText, byPlace, sessionsWith, sessionText, type PlaceGroup } from "../logic/claudeSessions.ts";
import { chatHref } from "../logic/route.ts";
import { NO_REPO } from "../logic/sidebar.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, ErrorText, IconButton, Link } from "./bits.tsx";
import { goTo, useAction, useAnswer, useNow } from "./hooks.ts";

const FEW = 4;
const FEW_IN_PLACE = 3;
const FEW_PLACES = 5;
const STEP = 40;
const moreText = (left: number) => (left <= STEP ? `Show ${left} more` : `Show ${STEP} more of ${left.toLocaleString("en")}`);
const ROW = "flex min-h-8 min-w-0 flex-1 flex-col rounded-md px-1.5 py-1 text-left hover:bg-hover disabled:opacity-60";

/** What was talked about with Claude on this computer outside of the app. Nothing at all when there is nothing. */
export function ClaudeSessions({ client, repoId }: { client: WsClient; /** Null: no repo is picked. */ repoId: string | null }) {
  const [scope, setScope] = useState<"repo" | "all">(repoId === null ? "all" : "repo");
  const { data, error, refresh } = useAnswer(client, "sessions.list", { projectId: repoId, here: scope === "repo" }, ["repos"]);
  const [typed, setTyped] = useState("");
  /** How many are shown of the lists that were opened: "" is the one of this repo, else a folder. */
  const [opened, setOpened] = useState<ReadonlyMap<string, number>>(new Map());
  const [fewPlaces, setFewPlaces] = useState(FEW_PLACES);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const now = useNow();
  const bringing = useAction({ again: true });
  // A window that was only hidden comes back without the keyboard.
  useEffect(() => {
    const look = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [refresh]);

  const all = data?.sessions ?? [];
  const others = data?.elsewhere ?? 0;
  if (all.length + others === 0) return <ErrorText>{error}</ErrorText>;
  const here = all.filter((s) => s.here);
  /** The other folders are still on their way. */
  const waits = scope === "all" && others > 0;
  const list = scope === "repo" ? here : waits ? [] : all;
  const hits = sessionsWith(list, typed);
  const places = new Map(data!.places.map((p) => [p.folder, p.goes]));
  const groups = scope === "all" ? byPlace(hits, data!.places) : [];
  const picked = list.filter((s) => ticked.has(s.id) && s.threadId === null);
  const tick = (sessions: readonly ClaudeSessionLine[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const s of sessions) if (on) next.add(s.id); else next.delete(s.id);
      return next;
    });
  const show = (id: string, most: number) => setOpened((was) => new Map(was).set(id, most));
  const projectId = scope === "repo" ? repoId : null;
  const rows = (sessions: ClaudeSessionLine[], id: string, few: number, under: string | null) => {
    const most = opened.get(id) ?? few;
    return (
    <>
      <ul className="rows">
        {sessions.slice(0, most).map((s) => (
          <Row key={s.id} client={client} session={s} text={sessionText(s, now, under)} projectId={projectId} asks={s.gone && places.get(s.place) !== "none"} ticked={ticked.has(s.id)} onTick={(on) => tick([s], on)} />
        ))}
      </ul>
      {sessions.length > few && (
        <button type="button" aria-expanded={sessions.length <= most} onClick={() => show(id, sessions.length <= most ? few : most + STEP)} className="min-h-8 self-start px-1 pointer-coarse:min-h-10 text-sm text-quiet hover:text-ink">
          {sessions.length <= most ? "Show fewer" : moreText(sessions.length - most)}
        </button>
      )}
    </>
    );
  };
  return (
    <section aria-label="Continue a Claude session" className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="font-medium">Continue a Claude session</h2>
        {repoId !== null && (
          <div role="group" aria-label="Which sessions" className="segments text-sm">
            {(["repo", "all"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={scope === v} onClick={() => (setScope(v), setTicked(new Set()))}>
                {v === "repo" ? "This repo" : "Everything on this computer"}
              </button>
            ))}
          </div>
        )}
      </div>
      {list.length > FEW && <input aria-label="Search sessions" value={typed} autoComplete="off" spellCheck={false} placeholder="Search by title, branch or folder" onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setTyped("")} className="field text-sm!" />}
      <Bringing client={client} />
      {waits && (error ? <ErrorText>{error}</ErrorText> : <p role="status" className="text-sm text-quiet">Looking in all folders…</p>)}
      {!waits && list.length === 0 && (
        <p className="text-sm text-quiet">
          None in this repo. {all.length - here.length + others} in other folders.
        </p>
      )}
      {list.length > 0 && hits.length === 0 && <p className="text-sm text-quiet">No session with these words.</p>}
      {scope === "repo" && hits.length > 0 && (
        <div className="flex flex-col">
          {hits.filter(isFree).length > 1 && <TickAll sessions={hits} ticked={ticked} onTick={tick} label={typed.trim() === "" ? "All in this repo" : "All that were found"}><span className="text-sm text-quiet">{typed.trim() === "" ? `All ${hits.length}` : `All ${hits.length} found`}</span></TickAll>}
          {rows(hits, "", FEW, data!.root)}
        </div>
      )}
      {groups.slice(0, fewPlaces).map((g) => (
        <section key={g.folder} aria-label={g.folder} className="flex flex-col">
          <TickAll sessions={g.sessions} ticked={ticked} onTick={tick} label={`All in ${g.folder}`}>
            <h3 className="min-w-0 truncate text-sm font-medium" title={g.folder}>{g.folder}</h3>
            <span className="shrink-0 text-xs text-quiet">{g.sessions.length}</span>
            <span className="ml-auto shrink-0 truncate pl-2 text-xs text-quiet max-sm:hidden">{goesTo(g)}</span>
          </TickAll>
          {rows(g.sessions, g.folder, FEW_IN_PLACE, g.folder)}
        </section>
      ))}
      {groups.length > FEW_PLACES && (
        <button type="button" aria-expanded={groups.length <= fewPlaces} onClick={() => setFewPlaces(groups.length <= fewPlaces ? FEW_PLACES : fewPlaces + STEP)} className="min-h-8 self-start text-sm text-quiet hover:text-ink pointer-coarse:min-h-10">
          {groups.length <= fewPlaces ? "Show fewer folders" : groups.length === fewPlaces + 1 ? "Show 1 more folder" : groups.length - fewPlaces <= STEP ? `Show ${groups.length - fewPlaces} more folders` : `Show ${STEP} more of ${groups.length - fewPlaces} folders`}
        </button>
      )}
      <ErrorText>{bringing.error}</ErrorText>
      {picked.length > 0 && (
        <div className="sticky bottom-0 -mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-card px-3 py-2">
          <p className="min-w-52 flex-1 text-sm text-quiet">{whatHappens(picked, scope === "all" ? byPlace(picked, data!.places) : [])}</p>
          <div className="flex gap-2">
            <Button look="quiet" onClick={() => setTicked(new Set())}>
              Clear
            </Button>
            <Button
              look="main"
              disabled={bringing.phase !== "ready"}
              onClick={() =>
                void bringing.run(async () => {
                  await client.request("sessions.bring", { projectId, sessionIds: picked.map((s) => s.id) });
                  setTicked(new Set());
                })
              }
            >
              {picked.length === 1 ? "Bring in 1 session" : `Bring in ${picked.length} sessions`}
            </Button>
          </div>
        </div>
      )}
      <p className="text-xs text-quiet">
        Claude Code deletes sessions nobody used for 30 days, unless you changed that. Older ones are gone.
        {scope === "all" && data!.temporary > 0 && ` ${data!.temporary === 1 ? "1 more ran in a folder" : `${data!.temporary} more ran in folders`} for temporary files and ${data!.temporary === 1 ? "is" : "are"} not shown.`}
      </p>
    </section>
  );
}

const isFree = (s: ClaudeSessionLine) => s.threadId === null;
const goesTo = ({ goes, repo }: PlaceGroup) => (goes === "repo" ? `Goes to ${repo}` : goes === "new" ? "Is added to your repos" : NO_REPO);

/** Before many are brought in: what is different afterwards. */
function whatHappens(picked: readonly ClaudeSessionLine[], groups: readonly PlaceGroup[]): string {
  const fresh = groups.filter((g) => g.goes === "new").length;
  const gone = picked.filter((s) => s.gone && (groups.length === 0 || groups.some((g) => g.folder === s.place && g.goes !== "none"))).length;
  return [
    "They become chats in the left bar. It costs nothing until you write.",
    fresh === 0 ? null : fresh === 1 ? "1 folder is added to your repos." : `${fresh} folders are added to your repos.`,
    gone === 0 ? null : gone === 1 ? "1 ran in a folder that is gone and goes on in the folder of its repo." : `${gone} ran in folders that are gone and go on in the folder of their repo.`,
  ].filter(Boolean).join(" ");
}

const TICK = "flex size-8 shrink-0 items-center justify-center pointer-coarse:size-10";

function TickAll({ sessions, ticked, onTick, label, children }: { sessions: readonly ClaudeSessionLine[]; ticked: ReadonlySet<string>; onTick: (sessions: readonly ClaudeSessionLine[], on: boolean) => void; label: string; children: ReactNode }) {
  const free = sessions.filter(isFree);
  const on = free.filter((s) => ticked.has(s.id)).length;
  return (
    <label className="flex min-h-8 min-w-0 items-center gap-2 pr-1.5 pl-[7px] pointer-coarse:min-h-10">
      <span className={`${TICK} -mr-0.5`}>
        {free.length > 0 && <input type="checkbox" aria-label={label} checked={on > 0 && on === free.length} ref={(el) => void (el && (el.indeterminate = on > 0 && on < free.length))} onChange={(e) => onTick(free, e.target.checked)} />}
      </span>
      {children}
    </label>
  );
}

function Row({ client, session: s, text, projectId, asks, ticked, onTick }: { client: WsClient; session: ClaudeSessionLine; text: string; projectId: string | null; /** Its folder is gone, so the user says where to go on. */ asks: boolean; ticked: boolean; onTick: (on: boolean) => void }) {
  const [asked, setAsked] = useState(false);
  const opening = useAction({ again: true });
  const open = (place: "copy" | "own" | null) =>
    void opening.run(async () => {
      const { threadId } = await client.request("sessions.open", { projectId, sessionId: s.id, place });
      goTo(chatHref(threadId));
    });
  const busy = opening.phase !== "ready";
  const words = (
    <>
      <span className="w-full truncate" title={s.title}>
        {s.title}
      </span>
      <span className="w-full truncate text-xs text-quiet" title={text}>
        {s.threadId !== null && <span className="text-ink">Already a chat, </span>}
        {text}
      </span>
    </>
  );
  return (
    <li className="px-1.5! py-1">
      <div className="flex">
        {s.threadId === null ? (
          <label className={TICK}>
            <input type="checkbox" aria-label={`Pick ${s.title}`} checked={ticked} onChange={(e) => onTick(e.target.checked)} />
          </label>
        ) : (
          <span className={TICK} />
        )}
        {s.threadId !== null ? (
          <Link href={chatHref(s.threadId)} className={ROW}>
            {words}
          </Link>
        ) : (
          <button type="button" disabled={busy} aria-expanded={asks ? asked : undefined} onClick={() => (asks ? setAsked(!asked) : open(null))} className={ROW}>
            {words}
          </button>
        )}
      </div>
      {asked && (
        <div className="flex flex-wrap items-center gap-2 pt-1 pr-1.5 pb-2 pl-9.5 pointer-coarse:pl-11.5">
          <p className="min-w-56 flex-1 text-sm text-quiet">The folder it ran in was deleted. Claude still knows what was said and can go on somewhere else.</p>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => open("own")}>
              In your folder
            </Button>
            <Button look="main" disabled={busy} onClick={() => open("copy")}>
              In a new copy
            </Button>
          </div>
        </div>
      )}
      <div className="pl-9.5 empty:hidden">{opening.error && <ErrorText>{opening.error}</ErrorText>}</div>
    </li>
  );
}

/** How far it is with those that were ticked, also after the page was closed in between. */
function Bringing({ client }: { client: WsClient }) {
  const { data, error } = useAnswer(client, "sessions.bringing", {}, ["sessions"]);
  const stop = useAction({ again: true });
  const b = data?.bringing ?? null;
  if (b === null) return <ErrorText>{error}</ErrorText>;
  const at = b.done + b.failed.length;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-lg border border-line px-3 py-2">
      <div className="flex min-h-8 items-center gap-3">
        <p className="min-w-0 flex-1 text-sm">{bringingText(b)}</p>
        {b.running ? <Button onClick={() => void stop.run(() => client.request("sessions.stop", {}))}>Stop</Button> : <IconButton icon="close" label="Close" onClick={() => void stop.run(() => client.request("sessions.stop", {}))} />}
      </div>
      {b.running && (
        <div role="progressbar" aria-label="How far it is" aria-valuemin={0} aria-valuemax={b.total} aria-valuenow={at} className="h-[3px] overflow-hidden rounded-sm bg-line">
          <div className="h-full rounded-sm bg-ink transition-[width]" style={{ width: `${Math.max(2, (at / b.total) * 100)}%` }} />
        </div>
      )}
      {b.failed.length > 0 && (
        <ul className="max-h-48 overflow-y-auto text-sm">
          {b.failed.map((f) => (
            <li key={f.id} className="py-1 [overflow-wrap:anywhere]">
              {f.title} <span className="text-quiet">{f.why}</span>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{stop.error}</ErrorText>
    </div>
  );
}
