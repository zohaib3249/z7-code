import { useState } from "react";
import { PRIORITIES, PRIORITY_WORDS } from "../../../../shared/memory.ts";
import { EVERY_REPO, factFits, type MemoryPlace, placeKey, WHEN } from "../../logic/memory.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { goTo, useAnswer } from "../hooks.ts";
import { FactDialog, Facts } from "../memory/Facts.tsx";
import { Select } from "../Select.tsx";

/** With so many a field to search in is worth its place. */
const MANY = 8;

/** What agents remember for every repo, or for one. `repo` null = for every repo. */
export function MemorySection({ client, repo, adding, onAdding }: { client: WsClient; repo: string | null; adding: boolean; onAdding: (on: boolean) => void }) {
  const got = useAnswer(client, "memory.places", {}, ["memory", "repos"]);
  const list = useAnswer(client, "memory.list", { level: repo === null ? "app" : "repo", owner: repo }, ["memory"]);
  const [typed, setTyped] = useState("");
  const show = (id: string | null) => goTo([HREF.settings, "memory", ...(id === null ? [] : [encodeURIComponent(id)])].join("/"));
  const repos = got.data?.repos ?? [];
  const places: MemoryPlace[] = [EVERY_REPO, ...repos.map((r) => ({ level: "repo" as const, owner: r.projectId, title: r.title }))];
  const all = list.data?.facts ?? [];
  const facts = all.filter((f) => factFits(f, typed.trim()));
  const counted = (title: string, n: number) => (n === 0 ? title : `${title} (${n})`);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-1">
        <Select aria-label="Whose memory" value={repo ?? ""} options={[{ value: "", label: counted(EVERY_REPO.title, got.data?.app ?? 0) }, ...repos.map((r) => ({ value: r.projectId, label: counted(r.title, r.count) }))]} onPick={(id) => show(id === "" ? null : id)} />
        {all.length > MANY && <TextField type="search" aria-label="Search what is remembered" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} className="min-w-0 flex-[1_1_180px]" />}
      </div>
      <ErrorText>{got.error ?? list.error}</ErrorText>
      {list.data && all.length === 0 && (
        <div className="flex flex-col items-start gap-3 px-1">
          <p className="text-quiet">{repo === null ? "Nothing is remembered for every repo yet. Tell an agent how you want things done, and it offers to remember it. You can also write it here." : "Nothing is remembered for this repo yet. Agents save what you correct and what the next chat would run into again. You can also write it here."}</p>
          <Button onClick={() => onAdding(true)}>Remember something</Button>
        </div>
      )}
      {all.length > 0 && facts.length === 0 && <p className="px-1 text-quiet">Nothing has these words.</p>}
      {PRIORITIES.map((p) => {
        const these = facts.filter((f) => f.priority === p);
        // Kept in place, so "Bring it back" stays where the last one was.
        return all.length === 0 ? null : (
          <div key={`${repo}:${p}`} className={these.length === 0 ? "hidden has-[[role=status]]:block" : ""}>
            <section aria-label={PRIORITY_WORDS[p]}>
              <header className="px-1 pb-2">
                <h2 className="font-medium">{PRIORITY_WORDS[p]}</h2>
                <p className="text-sm text-quiet">{WHEN[p]}</p>
              </header>
              <Facts client={client} facts={these} places={places} />
            </section>
          </div>
        );
      })}
      {adding && <FactDialog client={client} draft={{ id: null, topic: "", text: "", priority: "important", level: repo === null ? "app" : "repo", owner: repo }} places={places} onClose={() => onAdding(false)} then={(p) => placeKey(p) !== placeKey({ level: repo === null ? "app" : "repo", owner: repo }) && show(p.owner)} />}
    </>
  );
}
