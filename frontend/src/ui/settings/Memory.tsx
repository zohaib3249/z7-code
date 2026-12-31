import { type ReactNode, useRef, useState } from "react";
import type { MemoryFact } from "../../../../shared/protocol.ts";
import { PRIORITIES, PRIORITY_WORDS } from "../../../../shared/memory.ts";
import { EVERY_REPO, type MemoryPlace, placeKey, WHEN } from "../../logic/memory.ts";
import { chatHref, HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Bones, ErrorText, Link, TextField } from "../bits.tsx";
import { goTo, useAnswer } from "../hooks.ts";
import { MoreRows } from "../long.tsx";
import { FactDialog, Facts } from "../memory/Facts.tsx";
import { useTyped } from "../pages.tsx";
import { Select } from "../Select.tsx";

/** With so many a field to search in is worth its place. */
const MANY = 8;
const APP = "app";
const STEP = 40;

/** What agents remember. `at` null = all of it, "app" = for every repo, else the id of a repo. */
export function MemorySection({ client, at, adding, onAdding }: { client: WsClient; at: string | null; adding: boolean; onAdding: (on: boolean) => void }) {
  const got = useAnswer(client, "memory.places", {}, ["memory", "repos"]);
  const [typed, setTyped] = useState("");
  const search = useTyped(typed.trim(), 150);
  const list = JSON.stringify([at, search]);
  const [open, setOpen] = useState({ list, most: STEP });
  const most = open.list === list ? open.most : STEP;
  const kept = useAnswer(client, "memory.all", { at, search, most }, ["memory", "repos"]);
  // Until the answer is about this place the one before is still there.
  const data = kept.data?.at === at ? kept.data : null;
  const show = (id: string | null) => goTo([HREF.settings, "memory", ...(id === null ? [] : [encodeURIComponent(id)])].join("/"));
  const repos = got.data?.repos ?? [];
  const everywhere: MemoryPlace[] = [EVERY_REPO, ...repos.map((r) => ({ level: "repo" as const, owner: r.projectId, title: r.title }))];
  const chats: MemoryPlace[] = (data?.chats ?? []).map((c) => ({ level: "chat", owner: c.threadId, title: c.title }));
  const facts = data?.facts ?? [];
  const inPlace = (p: MemoryPlace) => (f: MemoryFact) => placeKey(f) === placeKey(p);
  const one = at === null ? null : (everywhere.find((p) => (p.owner ?? APP) === at) ?? null);
  const count = data?.kept ?? 0;
  const known = one === null ? (got.data?.all ?? 0) : one.level === "app" ? (got.data?.app ?? 0) : (repos.find((r) => r.projectId === at)?.count ?? 0);
  const counted = (title: string, n: number) => (n === 0 ? title : `${title} (${n})`);
  const startsAt = one ?? EVERY_REPO;
  // Kept in place once it was there, so "Bring it back" stays where the last one was.
  const drawn = useRef(new Set<string>());
  const group = (key: string, name: string, about: ReactNode, these: MemoryFact[], places: readonly MemoryPlace[], priority: boolean) => (these.length > 0 && drawn.current.add(`${at}:${key}`), drawn.current.has(`${at}:${key}`) && (
    <section key={`${at}:${key}`} aria-label={name} className={these.length === 0 ? "hidden has-[[role=status]]:block" : ""}>
      <header className="px-1 pb-2">
        <h2 className="font-medium [overflow-wrap:anywhere]">{name}</h2>
        <p className="text-sm text-quiet">{about}</p>
      </header>
      <Facts client={client} facts={these} places={places} priority={priority} />
    </section>
  ));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-1">
        <Select
          aria-label="Whose memory"
          value={one ? at! : ""}
          options={[{ value: "", label: counted("Everything", got.data?.all ?? 0) }, { value: APP, label: counted(EVERY_REPO.title, got.data?.app ?? 0) }, ...repos.map((r) => ({ value: r.projectId, label: counted(r.title, r.count) }))]}
          onPick={(id) => show(id === "" ? null : id)}
        />
        {(known > MANY || typed !== "") && <TextField type="search" aria-label="Search what is remembered" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} className="min-w-0 flex-[1_1_180px]" />}
      </div>
      <ErrorText>{got.error ?? kept.error}</ErrorText>
      {!data && !kept.error && <Bones className="px-1" />}
      {data && count === 0 && (
        <p className="px-1 text-quiet">
          {one === null
            ? "Nothing is remembered yet. Tell an agent in any chat what to remember, for example “Remember for every repo: check the code first”, or write it here."
            : one.level === "app"
              ? "Nothing is remembered for every repo yet. Tell an agent “Remember this for every repo”, or write it here."
              : "Nothing is remembered for this repo yet. Agents save what you correct and what the next chat would run into again. You can also write it here."}
        </p>
      )}
      {data && count > 0 && facts.length === 0 && <p className="px-1 text-quiet">Nothing has these words.</p>}
      {one
        ? PRIORITIES.map((p) => group(p, PRIORITY_WORDS[p], WHEN[p], facts.filter((f) => f.priority === p), everywhere, false))
        : [
            ...everywhere.map((p) => group(placeKey(p), p.title, p.level === "app" ? "Holds in every chat." : "Holds in chats of this repo.", facts.filter(inPlace(p)), everywhere, true)),
            ...chats.map((c) =>
              group(
                placeKey(c),
                c.title,
                <>
                  Holds only in{" "}
                  <Link href={chatHref(c.owner!)} className="underline underline-offset-2 hover:text-ink">
                    this chat
                  </Link>
                  .
                </>,
                facts.filter(inPlace(c)),
                [{ ...c, title: "Only this chat" }, ...everywhere],
                true,
              ),
            ),
          ]}
      {data && data.more > 0 && <MoreRows left={data.more} disabled={most > facts.length} onClick={() => setOpen({ list, most: most + STEP })} />}
      {adding && <FactDialog client={client} draft={{ id: null, topic: "", text: "", priority: "important", level: startsAt.level, owner: startsAt.owner }} places={everywhere} onClose={() => onAdding(false)} then={(p) => one && placeKey(p) !== placeKey(one) && show(p.owner ?? APP)} />}
    </>
  );
}
