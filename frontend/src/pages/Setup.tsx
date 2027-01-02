import { useEffect, useState, type FormEvent } from "react";
import type { InstallHelp, SetupView } from "../../../shared/protocol.ts";
import { plainError } from "../logic/errors.ts";
import { hostOs, installHelp } from "../logic/os.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Accounts } from "../ui/Accounts.tsx";
import { Blank, Button, ErrorText, PageHead, TextField } from "../ui/bits.tsx";
import { useAnswer } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { Section } from "../ui/settings/bits.tsx";
import { SkillsRepoPicker } from "../ui/settings/SkillsRepo.tsx";

const LOOK_AGAIN_MS = 4_000;
/** What was typed is kept when the page is closed halfway. */
const DRAFT_KEY = "z7:setup";
interface Draft {
  folder?: string;
  rules?: string;
}
const readDraft = (): Draft => {
  try {
    return (JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") as Draft) ?? {};
  } catch {
    return {};
  }
};

export function Setup({ client, onDone }: { client: WsClient; onDone: () => void }) {
  const here = useAnswer(client, "setup.get", {}, ["setup"]);
  const repos = useAnswer(client, "repos.list", {}, ["repos", "settings"]);
  const saved = useAnswer(client, "settings.get", {}, ["settings"]);
  const [draft, setDraft] = useState(readDraft);
  const [busy, setBusy] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<{ at: "folder" | "rules" | "end"; message: string } | null>(null);
  const write = (patch: Draft) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
    setError(null);
  };

  // Something is missing on this computer: notice by ourselves when it is fixed.
  const lacking = here.data !== null && (here.data.gitMissing || here.data.ghMissing || here.data.claude.state !== "ok");
  const { refresh } = here;
  useEffect(() => {
    if (!lacking) return;
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [lacking, refresh]);

  if (!here.data || !saved.data) {
    const problem = here.error ?? saved.error;
    return (
      <Blank title={problem ? "This page could not be loaded" : "Looking at this computer…"}>
        <ErrorText>{problem}</ErrorText>
        {problem && <Button onClick={() => location.reload()}>Reload the page</Button>}
      </Blank>
    );
  }
  const { settings, home } = saved.data;
  const tilde = (path: string) => (path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  const folder = draft.folder ?? tilde(settings.workingFolder ?? here.data.suggestedFolder);
  const rules = draft.rules ?? (settings.teamRepo ? tilde(settings.teamRepo) : "");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    let at: "folder" | "rules" | "end" = "folder";
    try {
      setBusy("Saving…");
      await client.request("settings.update", { patch: { workingFolder: folder.trim() }, make: true });
      at = "rules";
      if (rules.trim() !== (settings.teamRepo ? tilde(settings.teamRepo) : "")) {
        setBusy("Getting the skills repo…");
        await client.request("setup.rulesRepo", { repo: rules.trim() || null });
      }
      at = "end";
      await client.request("settings.update", { patch: { setupDone: true } });
      localStorage.removeItem(DRAFT_KEY);
      onDone();
    } catch (err) {
      setError({ at, message: plainError(err) });
    }
    setBusy(null);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <form onSubmit={submit} className="mx-auto flex max-w-[640px] flex-col gap-7 px-4 py-8 md:py-14">
        <PageHead title="Set up Z7 Code" about="Three choices. You can change them later in Settings." />
        <Missing view={here.data} />
        <Section title="GitHub accounts to show">
          <Accounts client={client} repos={repos.data} signIn={here.data.signIn} />
          <ErrorText>{repos.error}</ErrorText>
        </Section>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="folder" className="px-1 font-medium">
            Working folder
          </label>
          <p className="-mt-1.5 px-1 text-sm text-quiet">Repos you open are cloned here. Agents work in separate copies, so this folder stays clean. It is made if it isn't there yet.</p>
          <TextField id="folder" value={folder} spellCheck={false} autoComplete="off" onChange={(e) => write({ folder: e.target.value })} className="mt-1 font-mono text-sm" />
          {error?.at === "folder" && <ErrorText>{error.message}</ErrorText>}
        </div>
        <section aria-labelledby="rules" className="flex flex-col gap-1.5">
          <h2 id="rules" className="px-1 font-medium">
            Skills repo
          </h2>
          <p className="-mt-1.5 px-1 text-sm text-quiet">Optional. Your team’s rules, skills and agents, and which repo is connected to which. Every chat gets what belongs to its repo.</p>
          <div className="mt-1 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-card py-2 pr-2 pl-4">
            <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${rules === "" ? "text-quiet" : "font-mono text-sm"}`}>{rules || "None"}</span>
            {rules !== "" && (
              <Button look="quiet" disabled={busy !== null} onClick={() => write({ rules: "" })}>
                Use none
              </Button>
            )}
            <Button disabled={busy !== null} aria-label={rules === "" ? "Choose a skills repo" : "Change the skills repo"} onClick={() => setPicking(true)}>
              {rules === "" ? "Choose" : "Change"}
            </Button>
          </div>
          {error?.at === "rules" && <ErrorText>{error.message}</ErrorText>}
        </section>
        <footer className="flex flex-wrap items-center gap-3 px-1">
          <span className="flex flex-1 items-center gap-2 text-sm">
            {here.data.claude.state === "ok" ? (
              <>
                <Icon name="check" className="text-good" /> <span className="text-quiet">Claude is signed in</span>
              </>
            ) : (
              <span className="text-ask">Claude can't answer yet, see above.</span>
            )}
          </span>
          {error?.at === "end" && <ErrorText>{error.message}</ErrorText>}
          <Button type="submit" look="main" disabled={busy !== null || folder.trim() === "" || here.data.gitMissing}>
            {busy ?? "Open workspace"}
          </Button>
        </footer>
      </form>
      {picking && <SkillsRepoPicker client={client} onClose={() => setPicking(false)} onChoose={(use) => write({ rules: tilde(use) })} />}
    </div>
  );
}

/** The backend's own plan for the computer it runs on: the first way it has, and how many more there are. */
function fromBackend(what: "git" | "gh", help: InstallHelp): { text: string; command: string | null } {
  const why = installHelp(what, null).text.split(". ")[0]!;
  if (help.tries.length === 0) return { text: `${why}. ${help.note ?? ""}`, command: null };
  const where = help.shell === "powershell" ? "PowerShell" : "a terminal";
  const others = help.tries.length > 1 ? ` (if it doesn’t work: ${help.tries.slice(1).join(", or ")})` : "";
  return { text: `${why}. Install it with this in ${where}${others}${help.shell === "powershell" ? ", then quit Z7 Code and open it again" : ""}:`, command: help.tries[0]! };
}

function Missing({ view }: { view: SetupView }) {
  const { claude } = view;
  const rows: { title: string; text: string; command: string | null }[] = [];
  if (view.gitMissing) rows.push({ title: "Git is not on this computer", ...(view.gitInstall ? fromBackend("git", view.gitInstall) : installHelp("git", hostOs())) });
  if (view.ghMissing) rows.push({ title: "GitHub's program is not on this computer", ...(view.ghInstall ? fromBackend("gh", view.ghInstall) : installHelp("gh", hostOs())) });
  if (claude.state === "signed-out") rows.push({ title: "Claude is not signed in", text: "Run this in a terminal and follow it:", command: claude.command });
  if (claude.state === "missing") rows.push({ title: "Claude Code is not here", text: "Run this in the folder of Z7 Code, then start the app again:", command: claude.command });
  if (claude.state === "unknown") rows.push({ title: "It is not clear if Claude is signed in", text: "If chats don't get an answer, run this in a terminal:", command: claude.command });
  if (rows.length === 0) return null;
  return (
    <section aria-label="Still missing" className="flex flex-col gap-2">
      {rows.map((r) => (
        <div key={r.title} className="flex flex-col gap-1.5 rounded-lg border border-ask/40 bg-card p-4">
          <h2 className="font-medium text-ask">{r.title}</h2>
          <p className="text-sm text-quiet">{r.text}</p>
          {r.command && <code className="rounded-md bg-raised px-3 py-2 font-mono text-sm select-all [overflow-wrap:anywhere]">{r.command}</code>}
        </div>
      ))}
      <p className="text-sm text-quiet">This page notices by itself when it is done.</p>
    </section>
  );
}
