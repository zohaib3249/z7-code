import { useState } from "react";
import type { Added, AddKind, FoundInClaude, PluginCommand, PluginRow } from "../../../../shared/protocol.ts";
import { countOf, startsPrograms } from "../../logic/library.ts";
import { recentProject } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, Switch } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAction, useAnswer, useShell } from "../hooks.ts";
import { useSearched } from "../long.tsx";
import { Select } from "../Select.tsx";
import { PartRow, Row, Section } from "./bits.tsx";
import { AddDialog, LISTS } from "../skills/AddDialog.tsx";
import { MayDo, PluginSettings, RunCommand } from "../skills/PluginParts.tsx";
import { Says } from "../skills/frame.tsx";
import { RepoSkills } from "../skills/RepoSkills.tsx";

/** What the user added of one kind, with what their Claude Code has of it. `adding` = the dialog of the button at the top. */
export function PluginsSection({ client, kind, adding, onAdding }: { client: WsClient; kind: "plugin" | "skill"; adding: boolean; onAdding: (open: boolean) => void }) {
  const { data, error } = useAnswer(client, "plugins.list", {}, ["agents", "tools"]);
  const [browse, setBrowse] = useState(false);
  const [said, setSaid] = useState<Added | null>(null);
  const mine = data?.plugins.filter((p) => p.kind === kind) ?? [];
  const list = useSearched(mine, (p) => `${p.title} ${p.about} ${p.from}`, kind === "plugin" ? "Search your plugins" : "Search your skills");
  return (
    <>
      <SaidNow said={said} />
      <ErrorText>{error}</ErrorText>
      <Section title={kind === "plugin" ? "Plugins you added" : "Skills you added"}>
        <PartRow>{list.find}</PartRow>
        {list.shown.map((p) => (
          <PluginLine key={p.id} client={client} plugin={p} onSaid={setSaid} />
        ))}
        {mine.length > 0 && list.found.length === 0 && <Row title="Nothing has these words" />}
        <PartRow>{list.more}</PartRow>
        {mine.length === 0 && (
          <Row title={data ? "None yet" : "Loading…"} about={data && "Pick from a list, or add one from any repo or folder."}>
            {data && <Button onClick={() => setBrowse(true)}>{LISTS[kind].label}</Button>}
          </Row>
        )}
      </Section>
      <FoundSection client={client} found={data?.found ?? []} kind={kind} onSaid={setSaid} />
      {kind === "skill" && <SkillsOfRepo client={client} />}
      {(adding || browse) && <AddDialog client={client} kind={kind} start={browse ? LISTS[kind].text : ""} onAdded={setSaid} onClose={() => (setBrowse(false), onAdding(false))} />}
    </>
  );
}

function SkillsOfRepo({ client }: { client: WsClient }) {
  const shell = useShell(client).data;
  const projects = shell?.projects ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const repo = projects.find((p) => p.id === picked) ?? projects.find((p) => p.id === (shell && recentProject(shell))) ?? projects[0];
  const { data, error } = useAnswer(client, "skills.list", { projectId: repo?.id ?? null }, ["agents", "settings", "repos"]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data || (data.broken.length === 0 && data.skills.every((s) => s.plugin !== undefined))) return null;
  return (
    <section aria-label="Skills of your repos" className="flex flex-col gap-2">
      <header className="flex flex-wrap items-center gap-x-1 px-1 font-medium">
        <h2>{repo ? "Skills that come with" : "Shared skills"}</h2>
        {repo && <Select aria-label="Repo" value={repo.id} onPick={setPicked} options={projects.map((p) => ({ value: p.id, label: p.title }))} className="min-h-6! max-w-full border-transparent! bg-transparent! px-1! font-medium text-ink!" />}
      </header>
      <div className="rounded-lg border border-line bg-card px-4 *:first:border-t-0">
        <RepoSkills key={repo?.id ?? ""} list={data} />
      </div>
    </section>
  );
}

/** What the user has in the terminal and not here yet. */
export function FoundSection({ client, found, kind, onSaid }: { client: WsClient; found: readonly FoundInClaude[]; kind: AddKind; onSaid: (said: Added) => void }) {
  const some = found.filter((f) => f.kind === kind);
  const list = useSearched(some, (f) => `${f.title} ${f.about ?? ""}`, "Search what is in your Claude Code");
  if (some.length === 0) return null;
  return (
    <Section title="In your Claude Code" about={`You have these in the terminal. Adding one makes a copy for the chats here${kind === "tool" ? ". Its keys are not copied: you are asked for them." : "."}`}>
      <PartRow>{list.find}</PartRow>
      {list.shown.map((f) => (
        <Row key={f.key} title={f.title} about={f.about && <p className="line-clamp-2">{f.about}</p>}>
          <AddFound client={client} at={f.key} title={f.title} onSaid={onSaid} />
        </Row>
      ))}
      {list.found.length === 0 && <Row title="Nothing has these words" />}
      <PartRow>{list.more}</PartRow>
    </Section>
  );
}

export function SaidNow({ said }: { said: Added | null }) {
  if (!said || said.added.length + said.notes.length === 0) return null;
  return (
    <div role="status" className="flex flex-col gap-1 rounded-lg border border-line px-4 py-3">
      {said.added.length > 0 && <p className="text-good [overflow-wrap:anywhere]">Added {said.added.join(", ")}.{said.notes.length === 0 && " Agents have it from your next message on."}</p>}
      <Says notes={said.notes} />
    </div>
  );
}

function AddFound({ client, at, title, onSaid }: { client: WsClient; at: string; title: string; onSaid: (said: Added) => void }) {
  const add = useAction({ again: true });
  return (
    <>
      <ErrorText>{add.error}</ErrorText>
      <Button aria-label={`Add ${title}`} disabled={add.phase !== "ready"} onClick={() => void add.run(async () => onSaid(await client.request("plugins.addFound", { key: at })))}>
        {add.phase === "ready" ? "Add" : "Adding…"}
      </Button>
    </>
  );
}

function PluginLine({ client, plugin: p, onSaid }: { client: WsClient; plugin: PluginRow; onSaid: (said: Added) => void }) {
  const work = useAction({ again: true });
  const [removing, setRemoving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [filling, setFilling] = useState(false);
  const [running, setRunning] = useState<PluginCommand | null>(null);
  const runs = startsPrograms(p);
  const single = p.kind === "skill";
  return (
    <Row
      title={p.title}
      about={
        <>
          <p className="line-clamp-2">{p.about}</p>
          <p className="text-xs">
            {[!single && countOf(p), p.version && `version ${p.version}`, `from ${p.from}`].filter(Boolean).join(" · ")}
          </p>
        </>
      }
      below={
        <>
          <ErrorText>{work.error}</ErrorText>
          {!p.on && p.missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2">
              <p className="text-sm text-ask">It needs {p.missing.join(" and ")} from you before it can be on.</p>
              <Button onClick={() => setFilling(true)}>Fill in</Button>
            </div>
          )}
          {p.on && p.commands.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {p.commands.map((c) => (
                <Button key={c.name} title={c.about} onClick={() => setRunning(c)}>
                  Run /{c.name}
                </Button>
              ))}
            </div>
          )}
          {!single && (p.skills.length > 0 || runs || p.runs.agents.length > 0) && (
            <details className="pt-1 text-sm">
              <summary className="w-fit cursor-pointer text-quiet hover:text-ink">What is in it</summary>
              {runs && <MayDo of={p} className="py-1.5" />}
              <ul className="flex flex-col gap-1 py-1.5">
                {[...p.runs.scripts, ...p.runs.commands.map((c) => ({ ...c, name: `/${c.name}` })), ...p.runs.agents.map((name) => ({ name, about: "An agent" })), ...p.skills].map((s) => (
                  <li key={s.name} className="[overflow-wrap:anywhere]">
                    {s.name} <span className="text-quiet">{s.about}</span>
                  </li>
                ))}
              </ul>
              {p.left.length > 0 && <p className="pb-1 text-quiet">Not used here: {p.left.join(" and ")}.</p>}
            </details>
          )}
          {filling && <PluginSettings client={client} plugin={p} onClose={() => setFilling(false)} />}
          {running && <RunCommand client={client} plugin={p} command={running} chat={null} start={null} onClose={() => setRunning(null)} />}
          {asking && (
            <Confirm title={`Switch on ${p.title}?`} yes="Switch on" look="main" work={() => client.request("plugins.turn", { id: p.id, on: true })} onClose={() => setAsking(false)}>
              <span className="mb-2 block">It runs programs on this computer. Only switch it on if you trust who made it.</span>
              <MayDo of={p} />
            </Confirm>
          )}
          {removing && (
            <Confirm title={`Remove ${p.title}?`} yes="Remove" work={() => client.request("plugins.remove", { id: p.id })} onClose={() => setRemoving(false)}>
              {p.tools.length > 0 ? `Agents lose all of it, also its MCP servers (${p.tools.join(", ")}), with the keys you filled in for them.` : p.settings.length > 0 ? "Agents can no longer use it, and what you filled in for it is gone." : "Agents can no longer use it."} You can add it again later.
            </Confirm>
          )}
        </>
      }
    >
      <Switch on={p.on} label={`Use ${p.title} in chats`} disabled={work.phase !== "ready"} onChange={(on) => (on && p.missing.length > 0 ? setFilling(true) : on && runs ? setAsking(true) : void work.run(() => client.request("plugins.turn", { id: p.id, on })))} />
      <Menu
        label={`More for ${p.title}`}
        items={[
          ...(p.settings.length > 0 ? [{ text: "Settings", onPick: () => setFilling(true) }] : []),
          { text: work.phase === "ready" ? "Get the newest" : "Getting it…", onPick: () => void work.run(async () => onSaid(await client.request("plugins.renew", { id: p.id }))) },
          { text: "Remove", tone: "bad", onPick: () => setRemoving(true) },
        ]}
      />
    </Row>
  );
}
