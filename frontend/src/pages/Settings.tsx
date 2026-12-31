import { useState } from "react";
import type { RepoRefresh, StartMode } from "../../../shared/protocol.ts";
import { plainError } from "../logic/errors.ts";
import { readSettings, settingsHref } from "../logic/settingsPages.ts";
import { HREF } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Accounts } from "../ui/Accounts.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { Blank, Button, ErrorText, Menu, Switch } from "../ui/bits.tsx";
import { Select } from "../ui/Select.tsx";
import { goTo, useAnswer, useShell } from "../ui/hooks.ts";
import { allowed, turnOnNotices } from "../ui/Notices.tsx";
import { CheckRow, Row, Section, useSave } from "../ui/settings/bits.tsx";
import { SettingsBones } from "../ui/PageBones.tsx";
import { SettingsFrame } from "../ui/settings/Frame.tsx";
import { AutomationsSection } from "../ui/settings/Automations.tsx";
import { AppearanceSection } from "../ui/settings/Appearance.tsx";
import { BackupsSection } from "../ui/settings/Backups.tsx";
import { VersionRow } from "../ui/settings/VersionRow.tsx";
import { ComputerSection } from "../ui/settings/Computer.tsx";
import { CopiesDialog, CopiesRows } from "../ui/settings/Copies.tsx";
import { DevicesSection } from "../ui/settings/Devices.tsx";
import { ExtensionsSection } from "../ui/settings/Extensions.tsx";
import { FreeSection } from "../ui/settings/FreeSection.tsx";
import { ShortcutsSection } from "../ui/settings/Shortcuts.tsx";
import { FolderDialog } from "../ui/settings/FolderDialog.tsx";
import { ProgramsSection } from "../ui/settings/Programs.tsx";
import { GOOGLE_STATE, GoogleDialog } from "../ui/settings/GoogleDialog.tsx";
import { JIRA_STATE, JiraDialog } from "../ui/settings/JiraDialog.tsx";
import { ProvidersSection } from "../ui/settings/Providers.tsx";
import { SavedMessagesSection } from "../ui/settings/SavedMessages.tsx";
import { SkillsRepoPicker, SkillsRepoSection } from "../ui/settings/SkillsRepo.tsx";
import { MemorySection } from "../ui/settings/Memory.tsx";
import { McpSection } from "../ui/settings/McpServers.tsx";
import { PluginsSection } from "../ui/settings/Plugins.tsx";
import { SLACK_STATE, SlackDialog } from "../ui/settings/SlackDialog.tsx";
import { MODE_NAMES } from "../../../shared/modes.ts";
import { choices } from "../logic/pick.ts";

const EVERY: Record<RepoRefresh, string> = { "5min": "Every 5 minutes", hour: "Every hour", manual: "Only when I ask" };
/** What the button at the top adds. */
const ADD = { memory: "Remember something", plugins: "Add plugin", skills: "Add skill", mcp: "Add MCP server" } as const;
const small = " text-sm";

/** `rest`: which page of it, or which dialog is open over one, so it can be reloaded and shared too. */
export function Settings({ client, rest }: { client: WsClient; rest: string[] }) {
  const saved = useAnswer(client, "settings.get", {}, ["settings"]);
  const { page, dialog } = readSettings(rest);
  // Only what the open page shows is asked for: looking at this computer starts programs.
  const repos = useAnswer(client, "repos.list", page === "github" ? {} : null, ["repos", "settings"]);
  const here = useAnswer(client, "setup.get", page === "github" || dialog === "working-folder" ? {} : null, ["setup"]);
  const jira = useAnswer(client, "jira.get", page === "apps" ? {} : null, ["jira"]);
  const slack = useAnswer(client, "slack.get", page === "apps" ? {} : null, ["slack"]);
  const google = useAnswer(client, "google.get", page === "apps" ? {} : null, ["google"]);
  const [adding, setAdding] = useState(false);
  const shell = useShell(client);

  const refreshing = useSave(client);
  const mode = useSave(client);
  const own = useSave(client);
  const flagged = useSave(client);
  const raw = useSave(client);
  const map = useSave(client);

  if (!saved.data) {
    if (!saved.error) return <SettingsBones page={page} />;
    return (
      <Blank title="Settings could not be loaded">
        <ErrorText>{saved.error}</ErrorText>
        <Button onClick={saved.refresh}>Try again</Button>
      </Blank>
    );
  }
  const { settings, home } = saved.data;
  const tilde = (path: string) => (path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  const close = () => goTo(settingsHref(page));
  const open = (...parts: string[]) => goTo([HREF.settings, ...parts.map(encodeURIComponent)].join("/"));
  const folder = async (patch: { workingFolder: string } | { copiesFolder: string }) => (await client.request("settings.update", { patch, make: true })).notes;
  const jiraState = jira.data && JIRA_STATE[jira.data.state];

  return (
    <SettingsFrame page={page} end={page in ADD && <Button look="main" onClick={() => setAdding(true)}>{ADD[page as keyof typeof ADD]}</Button>}>
      <ErrorText>{saved.error}</ErrorText>
      {page === "general" && (
        <>
        <Section title="General" alone>
          <Row title="New chats start in" below={mode.says}>
            <Select aria-label="First mode" className={small} value={settings.startMode} disabled={mode.busy} onPick={(startMode) => void mode.save({ startMode })} options={choices<StartMode>(MODE_NAMES)} />
          </Row>
          <NoticesRow client={client} setting={settings.notices} />
          <CheckRow title="Don’t keep flagged messages in the chat" about="When Claude’s safety check stops a message, it leaves this chat and Claude doesn’t read it again here. Anthropic may still keep its own record." on={settings.dropFlagged} saver={flagged} onChange={(on) => void flagged.save({ dropFlagged: on })} />
          <CheckRow title="Agents use the code map" about="They know which functions, pages and APIs there are and who uses them, so they open fewer files. You see it beside each chat, under Code map." on={settings.codeMap} saver={map} onChange={(on) => void map.save({ codeMap: on })} />
          <CheckRow title="Show the raw context in chats" about="For finding out why an agent did something: a link below each chat opens all that the model has in view, word for word, with the system prompt, tools, messages and results" on={settings.rawContext} saver={raw} onChange={(on) => void raw.save({ rawContext: on })} />
        </Section>
        <FreeSection client={client} settings={settings} />
        <SavedMessagesSection client={client} saved={settings.savedMessages} />
        <Section title="Version">
          <VersionRow client={client} />
        </Section>
        </>
      )}
      {page === "appearance" && <AppearanceSection />}
      {page === "shortcuts" && <ShortcutsSection />}
      {page === "extensions" && <ExtensionsSection client={client} />}
      {page === "providers" && (
        <>
        <ProvidersSection client={client} />
        <Section title="Claude Code">
          <CheckRow title="Use my own Claude Code settings" about="Adds your personal rules and tools to every chat" on={settings.ownClaudeSettings} saver={own} onChange={(on) => void own.save({ ownClaudeSettings: on })} />
        </Section>
        </>
      )}
      {page === "github" && (
        <>
          <Section title="Accounts" about="Their repos stand in the left bar.">
            <Accounts client={client} repos={repos.data} signIn={here.data?.signIn ?? { state: "none" }} />
            <ErrorText>{repos.error}</ErrorText>
          </Section>
          <Section title="Repos">
            <Row title="Update the repo list" about="Runs in the background, so the list opens at once" below={refreshing.says}>
              <Select aria-label="How often" className={small} value={settings.repoRefresh} disabled={refreshing.busy} onPick={(repoRefresh) => void refreshing.save({ repoRefresh })} options={choices(EVERY)} />
            </Row>
            <Row title="Always use a pull request" about="Agents can’t push straight to main">
              <span className="text-sm text-quiet">Always on</span>
            </Row>
          </Section>
        </>
      )}
      {page === "plugins" && <PluginsSection key="plugin" client={client} kind="plugin" adding={adding} onAdding={setAdding} />}
      {page === "skills" && <PluginsSection key="skill" client={client} kind="skill" adding={adding} onAdding={setAdding} />}
      {page === "memory" && <MemorySection client={client} at={rest[1] ?? null} adding={adding} onAdding={setAdding} />}
      {page === "automations" && <AutomationsSection client={client} />}
      {page === "mcp" && <McpSection client={client} adding={adding} onAdding={setAdding} />}
      {page === "apps" && (
        <Section title="Apps" alone>
          <Row title="Jira" about={jiraState ? <span className={jiraState.bad ? "text-ask" : ""}>{jiraState.text}</span> : "Loading…"} below={<ErrorText>{jira.error}</ErrorText>}>
            {jira.data && (
              <Button look={jira.data.state === "none" ? "plain" : "quiet"} aria-label={jira.data.state === "none" ? "Connect Jira" : "Manage Jira"} onClick={() => open("jira")}>
                {jira.data.state === "none" ? "Connect" : "Manage"}
              </Button>
            )}
          </Row>
          <Row title="Slack" about={slack.data ? <span className={SLACK_STATE(slack.data).bad ? "text-ask" : ""}>{SLACK_STATE(slack.data).text}</span> : "Loading…"} below={<ErrorText>{slack.error}</ErrorText>}>
            {slack.data && (
              <Button look={slack.data.state === "none" ? "plain" : "quiet"} aria-label={slack.data.state === "none" ? "Connect Slack" : "Manage Slack"} onClick={() => open("slack")}>
                {slack.data.state === "none" ? "Connect" : "Manage"}
              </Button>
            )}
          </Row>
          <Row title="Google Meet" about={google.data ? <span className={GOOGLE_STATE[google.data.state].bad ? "text-ask" : ""}>{GOOGLE_STATE[google.data.state].text}</span> : "Loading…"} below={<ErrorText>{google.error}</ErrorText>}>
            {google.data && (
              <Button look={google.data.state === "none" ? "plain" : "quiet"} aria-label={google.data.state === "none" ? "Connect Google Meet" : "Manage Google Meet"} onClick={() => open("google")}>
                {google.data.state === "none" ? "Connect" : "Manage"}
              </Button>
            )}
          </Row>
        </Section>
      )}
      {page === "devices" && <DevicesSection client={client} />}
      {page === "team" && <SkillsRepoSection client={client} onChange={() => open("skills-repo")} />}
      {page === "folders" && (
        <>
        <Section title="Folders and copies" alone>
          <Row title="Working folder" about="Repos are cloned here when you open them">
            <span className="flex min-w-0 items-center gap-2">
              <Path>{settings.workingFolder === null ? null : tilde(settings.workingFolder)}</Path>
              <Button look="quiet" className="-mr-3" aria-label="Change the working folder" onClick={() => open("working-folder")}>
                Change
              </Button>
            </span>
          </Row>
          <Row title="Agents’ copies" about="One folder per branch, away from your working folder">
            <span className="flex min-w-0 items-center gap-2">
              <Path>{tilde(settings.copiesFolder)}</Path>
              <Button look="quiet" className="-mr-3" aria-label="Change the folder of the agents’ copies" onClick={() => open("copies-folder")}>
                Change
              </Button>
            </span>
          </Row>
          <CopiesRows client={client} days={settings.copiesDays} onShow={() => open("copies")} />
        </Section>
        <BackupsSection client={client} />
        </>
      )}
      {page === "computer" && (
        <>
          <ComputerSection client={client} settings={settings} onCopies={() => open("copies")} />
          <ProgramsSection client={client} />
        </>
      )}

      {dialog === "working-folder" && (settings.workingFolder !== null || here.data || here.error) && <FolderDialog title="Working folder" label="Working folder" hint="Repos you open from now on are cloned here. The ones you have stay where they are." value={tilde(settings.workingFolder ?? here.data?.suggestedFolder ?? "")} onClose={close} onSave={(path) => folder({ workingFolder: path })} />}
      {dialog === "copies-folder" && <FolderDialog title="Agents’ copies" label="Folder for the agents’ copies" hint="New branches get their folder here. The ones that exist stay where they are." value={tilde(settings.copiesFolder)} onClose={close} onSave={(path) => folder({ copiesFolder: path })} />}
      {dialog === "copies" && <CopiesDialog client={client} onClose={close} />}
      {(dialog === "skills-repo" || dialog === "team-rules") && <SkillsRepoPicker client={client} onClose={close} />}
      {dialog === "jira" && jira.data && <JiraDialog client={client} jira={jira.data} onClose={close} />}
      {dialog === "slack" && slack.data && <SlackDialog client={client} slack={slack.data} onClose={close} />}
      {dialog === "google" && google.data && <GoogleDialog client={client} google={google.data} onClose={close} />}
    </SettingsFrame>
  );
}

const Path = ({ children }: { children: string | null }) => <span className={`min-w-0 text-sm [overflow-wrap:anywhere] ${children === null ? "text-quiet" : "font-mono"}`}>{children ?? "None"}</span>;

function NoticesRow({ client, setting }: { client: WsClient; setting: "ask" | "on" | "off" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const permission = allowed();
  const on = setting === "on";
  const turn = async (next: boolean) => {
    setBusy(true);
    setError(null);
    setError(await (next ? turnOnNotices(client) : client.request("settings.update", { patch: { notices: "off" } }).then(() => null)).catch(plainError));
    setBusy(false);
  };
  const blocked = on && permission !== "granted";
  return (
    <Row
      title="Tell me through the browser"
      about={blocked ? <span className="text-ask">Turned on, but this browser does not allow it for this page yet.</span> : "When an agent needs you or a long job is finished, and you look at something else"}
      below={<ErrorText>{error}</ErrorText>}
    >
      {blocked && permission === "default" && (
        <Button disabled={busy} onClick={() => void turn(true)}>
          Allow
        </Button>
      )}
      <Switch on={on} label="Tell me through the browser" disabled={busy} onChange={(next) => void turn(next)} />
    </Row>
  );
}

