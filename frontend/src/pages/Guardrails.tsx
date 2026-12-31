import { useState, type ReactNode } from "react";
import type { Guardrail, GuardLevel, StoppedAction } from "../../../shared/protocol.ts";
import { dayText } from "../logic/day.ts";
import { chatHref, HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { FreeNote, useFree } from "../ui/Free.tsx";
import { settingsHref } from "../logic/settingsPages.ts";
import { Bones, Button, ErrorText, Link, TextField } from "../ui/bits.tsx";
import { useAnswer } from "../ui/hooks.ts";
import { useSearched, useSteps } from "../ui/long.tsx";
import { useTyped } from "../ui/pages.tsx";
import { Select } from "../ui/Select.tsx";
import { Hint, RepoTitle, SkillsFrame, useSkillsRepo } from "../ui/skills/frame.tsx";
import { GuardDialog } from "../ui/skills/GuardDialog.tsx";

/** `rest`: the repo. */
export function Guardrails({ client, rest }: { client: WsClient; rest: string[] }) {
  const { repo, problem } = useSkillsRepo(client, "guardrails", rest[0]);
  const projectId = repo?.projectId ?? null;
  const list = useAnswer(client, "guardrails.list", { projectId }, ["guardrails", "settings", "agents", "repos"]);
  const free = useFree(client);
  const [open, setOpen] = useState<Guardrail | "new" | null>(null);
  const all = list.data?.guardrails ?? [];
  const row = (g: Guardrail) => {
    const place = g.scope === "builtin" ? "Built in" : g.scope === "global" ? "Global" : g.scope === "repo" ? repo!.name : g.where;
    const inside = (
      <>
        <span className="min-w-0 flex-1">
          <span className="block [overflow-wrap:anywhere]">{g.title}</span>
          {g.note && <span className="block text-sm text-quiet [overflow-wrap:anywhere]">{g.note}</span>}
        </span>
        <span className="max-w-[40%] shrink-0 text-right text-sm text-quiet [overflow-wrap:anywhere]">{place}</span>
      </>
    );
    const look = "flex items-center gap-4 py-2.5 text-left";
    return (
      <li key={g.id}>
        {g.href ? (
          <Link href={g.href} title={`Change it on the page of ${g.where}`} className={`${look} hover:bg-hover`}>
            {inside}
          </Link>
        ) : g.rule === null ? (
          <div className={look}>{inside}</div>
        ) : (
          <button type="button" aria-label={`Change ${g.title}`} onClick={() => setOpen(g)} className={`${look} hover:bg-hover`}>
            {inside}
          </button>
        )}
      </li>
    );
  };
  const words = (g: Guardrail) => `${g.title} ${g.note ?? ""} ${g.where ?? ""}`;
  const parts = {
    never: useSearched(all.filter((g) => g.level === "never"), words, "Search what is never allowed", projectId ?? ""),
    ask: useSearched(all.filter((g) => g.level === "ask"), words, "Search what asks you first", projectId ?? ""),
  };
  const part = (level: GuardLevel) => {
    const { find, shown, more } = parts[level];
    return (
      <>
        {find && <li className="py-2.5">{find}</li>}
        {shown.length === 0 ? <li className="py-2.5 text-sm text-quiet">{find ? "Nothing has these words." : "None"}</li> : shown.map(row)}
        {more && <li className="py-1.5">{more}</li>}
      </>
    );
  };
  return (
    <SkillsFrame
      tab="guardrails"
      repo={repo}
      problem={problem}
      action={
        repo && (
          <Button look="main" disabled={!list.data} onClick={() => setOpen("new")}>
            Add guardrail
          </Button>
        )
      }
    >
      {repo && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          <div className="min-w-0 flex-[1.7_1_0] px-4 py-6 md:px-8 lg:overflow-y-auto">
            <p className="max-w-[640px] px-1 text-quiet">Rules guide an agent. Guardrails stop it: the app checks every action before it happens, for every agent and helper, in every mode.</p>
            <div className="pt-4 empty:hidden"><FreeNote client={client}>The guardrails below are kept, but none of them counts until you turn that off.</FreeNote>{free === "passwords" && <p className="text-sm text-ask">Agents may see passwords right now: they can open files like .env, although the list below says never. <Link href={settingsHref("general")} className="underline underline-offset-2">Change it in Settings</Link></p>}</div>
            {repo.all.length > 0 && (
              <div className="px-1 pt-3 text-sm font-medium text-quiet">
                <RepoTitle tab="guardrails" repo={repo} before="As they hold in" />
              </div>
            )}
            <div className="pt-3 empty:hidden">
              <ErrorText>{list.error}</ErrorText>
            </div>
            {!list.data && !list.error && <Bones lines={8} className="px-1 pt-7" />}
            {list.data?.broken && (
              <div role="alert" className="mt-4 rounded-lg border border-ask p-4 [overflow-wrap:anywhere]">
                <p className="text-ask">The guardrail file of {repo.name} can’t be read, so everything that changes something asks you first.</p>
                <p className="pt-1 text-sm">{list.data.broken.why}</p>
                <p className="pt-1 font-mono text-sm text-quiet">{list.data.broken.path}</p>
              </div>
            )}
            {list.data && (
              <>
                <Part title="Never">
                  {part("never")}
                </Part>
                <Part title="Ask me first">
                  {part("ask")}
                </Part>
                <Part title="Stop at">
                  <li>
                    <Link href={HREF.limits} className="block py-2.5 hover:bg-hover">
                      <span className="block">When all agents stop, minutes per chat and how many work at once</span>
                      <span className="block text-sm text-quiet">These are on the page Limits</span>
                    </Link>
                  </li>
                </Part>
              </>
            )}
            <p className="px-1 pt-7 text-sm text-quiet">A repo or an agent can add guardrails. It can never remove one.</p>
          </div>
          <aside className="flex min-w-0 flex-[1_1_0] flex-col gap-10 border-line px-4 py-6 max-lg:border-t lg:overflow-y-auto lg:border-l">
            <Test client={client} projectId={projectId} />
            <Stopped client={client} />
          </aside>
        </div>
      )}
      {repo && open && <GuardDialog client={client} repo={repo} guardrail={open === "new" ? null : open} onClose={() => setOpen(null)} />}
    </SkillsFrame>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pt-7">
      <h2 className="px-1 pb-2 font-medium">{title}</h2>
      <ul className="rows">{children}</ul>
    </section>
  );
}

const TRY = ["git push origin main", "cat .env", "pnpm add papaparse", "pnpm test"];
const SAYS = { block: { text: "Blocked", color: "text-bad" }, ask: { text: "Asks you first", color: "text-ask" }, allow: { text: "Allowed", color: "text-good" } } as const;

function Test({ client, projectId }: { client: WsClient; projectId: string | null }) {
  const [typed, setTyped] = useState(TRY[0]!);
  const agents = useAnswer(client, "agents.list", { projectId }, ["agents", "settings", "repos"]).data?.agents.filter((a) => a.used && a.pick) ?? [];
  const [picked, setPicked] = useState("");
  const agent = agents.some((a) => a.name === picked) ? picked : "";
  const action = useTyped(typed.trim(), 150);
  return (
    <section aria-label="Test an action" className="flex flex-col gap-3">
      <h2 className="px-1 font-medium">Test an action</h2>
      <TextField aria-label="What an agent would do" value={typed} maxLength={5000} spellCheck={false} autoComplete="off" placeholder="git push origin main" onChange={(e) => setTyped(e.target.value)} className="w-full font-mono text-sm" />
      <Select aria-label="Which agent would do it" value={agent} onPick={setPicked} options={[{ value: "", label: "Any agent" }, ...agents.map((a) => ({ value: a.name, label: a.title }))]} className="self-start text-sm" />
      {action === "" ? <Hint>Type a command, or words like “open example.com” or “change src/app.ts”. Nothing is run.</Hint> : <Verdict client={client} projectId={projectId} action={action} agent={agent || null} />}
      <div className="flex flex-col items-start gap-0.5 px-1">
        <span className="text-sm text-quiet">Or try</span>
        {TRY.filter((t) => t !== action)
          .slice(0, 3)
          .map((t) => (
            <button key={t} type="button" onClick={() => setTyped(t)} className="min-h-7 font-mono text-sm text-quiet hover:text-ink">
              {t}
            </button>
          ))}
      </div>
    </section>
  );
}

function Verdict({ client, projectId, action, agent }: { client: WsClient; projectId: string | null; action: string; agent: string | null }) {
  const free = useFree(client) === "all";
  const { data, error } = useAnswer(client, "guardrails.test", { projectId, action, agent }, ["guardrails", "settings", "agents", "tools", "jira"]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <p className="text-quiet">Checking…</p>;
  const says = SAYS[data.decision];
  return (
    <div role="status" className="rounded-lg border border-line bg-card px-4 py-3 text-sm [overflow-wrap:anywhere]">
      <p className={`font-medium ${says.color}`}>{says.text}</p>
      <p className="pt-0.5 text-quiet">{data.decision === "allow" ? data.reason : data.unsure ?? (data.scope === "agent" && /^Blocked: \S.* may not /.test(data.reason)) ? (data.unsure ?? `${data.reason.replace("Blocked: ", "").split(/\. (?=[A-Z])/)[0]}.`) : `${data.title}. ${data.scope === "builtin" ? "This one is built in." : data.scope === "global" ? "It holds in every repo." : data.scope === "agent" ? "That is set on the agent’s own page." : "It holds in this repo."}`}</p>
      {data.hidden && <p className="pt-1 text-sm text-ask">It starts a script or program. The app can’t see what that does inside, so this is only the best it can tell.</p>}
      {!free && data.decision !== "block" && agent === null && <p className="pt-1 text-sm text-quiet">What one agent may do, and its own guardrails, come on top. Pick it above to see.</p>}
      {!free && data.decision === "allow" && <p className="pt-1 text-sm text-quiet">In a chat that asks before each step you are still asked.</p>}
    </div>
  );
}

function Stopped({ client }: { client: WsClient }) {
  const { data, error } = useAnswer(client, "guardrails.stopped", {}, ["guardrails"]);
  const [all, setAll] = useState(false);
  const stopped = data?.stopped ?? [];
  const list = useSteps(stopped);
  const about = (s: StoppedAction) => [s.repo, dayText(s.at)].filter(Boolean).join(", ") + (s.times > 1 ? `, ${s.times} times` : "");
  return (
    <section aria-label="Stopped this week" className="flex flex-col">
      <h2 className="px-1 pb-2 font-medium">Stopped this week</h2>
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="rows px-4 py-3 text-sm text-quiet">Loading…</p>}
      {data && stopped.length === 0 && <p className="rows px-4 py-3 text-sm text-quiet">Nothing was stopped.</p>}
      <ul className={stopped.length > 0 ? "rows" : ""}>
        {(all ? list.shown : stopped.slice(0, 8)).map((s) => (
          <li key={s.id} className="py-2.5">
            <p className="line-clamp-3 [overflow-wrap:anywhere]">
              {s.agent} tried to {s.words}
            </p>
            <p className="text-sm text-quiet [overflow-wrap:anywhere]">
              {about(s)}. {s.guardrail}
              {s.chat && (
                <>
                  {". "}
                  <Link href={chatHref(s.chat.id)} className="underline underline-offset-2 hover:text-ink">
                    Open the chat
                  </Link>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
      {!all && stopped.length > 8 && (
        <Button look="quiet" className="mt-1 -ml-2 self-start" onClick={() => setAll(true)}>
          Show {stopped.length - 8} more
        </Button>
      )}
      {all && list.more}
    </section>
  );
}
