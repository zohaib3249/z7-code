// Methods for settings, agents, rules, guardrails, the inbox and automations. Types only; `protocol.ts` adds them to its map.

import type { TerminalPlan, TerminalView } from "../backend/src/terminal/types.ts";
import type { MapView } from "../backend/src/rules/mapView.ts";
import type { GuardLevel, GuardrailList, GuardVerdict, StoppedAction } from "../backend/src/guardrails/types.ts";
import type { DecisionAnswer, DecisionRow, FeedMark, FeedView } from "../backend/src/inbox/types.ts";
import type { DocsDraft, DocsView, Given, RuleAsked, RuleFields, RuleIdea, RuleFile, RuleList, RuleRef, RuleSaved, RulesNews, RepoState, RepoUpdate } from "../backend/src/rules/types.ts";
import type { Settings, SettingsSaved, SettingsView } from "../backend/src/settings/types.ts";
import type { ArtifactFile, ArtifactMore, ArtifactPage, ArtifactRow, ArtifactSaved, ArtifactSpot, ArtifactView, ArtifactWriting } from "../backend/src/artifacts/types.ts";
import type { Job } from "../backend/src/jobs/types.ts";
import type { Agent, AgentAsked, AgentDraft, AgentFields, AgentList, AgentRef, AgentSaved, SkillList } from "../backend/src/skills/types.ts";
import type { Automation, AutomationDraft, AutomationFields, AutomationsView, CodePlace, Connected, NeedsView, PullAbout, PullChanges, PullDraft, PullRemark, RepoNote, ReviewFix, TodayView, WatchedEvent, WatchedView } from "../backend/src/automations/types.ts";
import type { DatabaseMethods } from "./database.ts";
import type { FileDiff } from "./work.ts";
import type { BoardView, JiraTicket, JiraView, TicketLink, TicketView } from "../backend/src/jira/types.ts";
import type { ContextPick, ContextRow, ContextView } from "../backend/src/context/types.ts";
import type { GoogleTranscripts, GoogleView } from "../backend/src/google/types.ts";
import type { SlackChannel, SlackFound, SlackView } from "../backend/src/slack/types.ts";
import type { Attachment } from "./work.ts";
import type { MergeStyle } from "../backend/src/github/pullTypes.ts";
import type { NewFrom, OnePull, OwnGoAlong, MorePulls, PartChanges, PullCommit, PullPart, PullTask, PullView, PullWords, PutAway, RepoPulls, Revisions } from "../backend/src/pull/types.ts";
export type { ArtifactFile, ArtifactKind, ArtifactMore, ArtifactPage, ArtifactRow, ArtifactSaved, ArtifactSpot, ArtifactVersion, ArtifactView, ArtifactWriting } from "../backend/src/artifacts/types.ts";
export type { CheckState, MergeStyle, Pull, PullCheck } from "../backend/src/github/pullTypes.ts";
export type { BranchState, CommentWork, InnerPull, CommitLine, FreeBranch, NewFrom, OnePull, OpenPull, OwnGoAlong, PartChanges, PullCommit, PullPart, PullTalk, PullTask, PullView, PullWords, PutAway, RepoPulls, Revision, Revisions } from "../backend/src/pull/types.ts";
import type { Notice } from "../backend/src/notices/types.ts";
import type { Added, CommandSaid, Looked, PluginList } from "../backend/src/plugins/types.ts";
export type { Added, AddKind, CommandSaid, FilledSetting, FoundInClaude, PluginCommand, Runs, Looked, LookItem, PluginList, PluginRow } from "../backend/src/plugins/types.ts";
import type { ToolCalls, ToolServer, ToolServerFields, ToolServerList } from "../backend/src/tools/servers/types.ts";

export type { Guardrail, GuardLevel, GuardrailList, GuardScope, GuardVerdict, StoppedAction } from "../backend/src/guardrails/types.ts";
export type { Agent, AgentAsked, AgentDraft, AgentFields, AgentList, AgentRef, AgentRow, AgentSaved, AgentSnapshot, AgentUse, ContextFile, SkillList, SkillPlace, SkillRow } from "../backend/src/skills/types.ts";
export type { Decision, DecisionAnswer, DecisionKind, DecisionKinds, DecisionRow, DecisionStatus, FeedMark, FeedRow, FeedView, ReviewExplain } from "../backend/src/inbox/types.ts";
export type { Disagreement, DocsDraft, DocsPage, DocsView, Given, GivenItem, RuleAdd, RuleAsked, RuleFields, RuleIdea, RuleTried, RuleQuote, RuleFile, RuleList, RuleRef, RuleRow, RuleSaved, RulesNews, RepoAge, RepoState, RepoUpdate, RuleWhen, Touch } from "../backend/src/rules/types.ts";
export type { BoardPlace, BoardView, JiraBoard, JiraComment, JiraStep, JiraTicket, JiraTicketFull, JiraView, TicketChat, TicketLink, TicketView } from "../backend/src/jira/types.ts";
export type { Automation, AutomationDraft, AutomationFields, AutomationRun, AutomationsView, CodePlace, Connected, NeedsView, PageChange, PullAbout, PullChanges, PullDraft, PullFile, PullRemark, RepoNote, ReviewFix, ReviewRow, RunState, StopAt, TodayView, Trigger, WaitingNotes, WatchedEvent, WatchedRow, WatchedView } from "../backend/src/automations/types.ts";
export type { ContextAbout, ContextKind, ContextPick, ContextRow, ContextView, ContextWhat } from "../backend/src/context/types.ts";
export type { GoogleTranscript, GoogleTranscripts, GoogleView } from "../backend/src/google/types.ts";
export type { SlackChannel, SlackFound, SlackView } from "../backend/src/slack/types.ts";
export type { Job, JobKind } from "../backend/src/jobs/types.ts";
export type { TerminalPart, TerminalPlan, TerminalView } from "../backend/src/terminal/types.ts";
export type { Notice } from "../backend/src/notices/types.ts";
export type { ToolCall, ToolCalls, ToolServer, ToolServerFields, ToolServerList, ToolTest, ToolValue } from "../backend/src/tools/servers/types.ts";
export type { CopiesDays, RepoRefresh, SavedMessage, Settings, SettingsSaved, SettingsView, StartMode } from "../backend/src/settings/types.ts";

export type { MappedRepo, MapView, SharedThing } from "../backend/src/rules/mapView.ts";

export type * from "./database.ts";

export interface TeamMethods extends DatabaseMethods {
  "settings.get": { params: Record<string, never>; result: SettingsView };
  /** Only the named settings change. `make` = create a folder that isn't there yet (without it: `not_found`). */
  "settings.update": { params: { patch: Partial<Settings>; make?: boolean }; result: SettingsSaved };
  /** What Claude cost since midnight, all chats and helpers together, and how much it may. */
  /** What happened in the last minutes that is worth a notice of the browser. */
  "notices.list": { params: Record<string, never>; result: { notices: Notice[] } };
  "jira.get": { params: Record<string, never>; result: JiraView };
  /** Tried first; only what works is kept. The token goes to the Keychain. */
  "jira.connect": { params: { site: string; email: string; token: string }; result: JiraView };
  "jira.disconnect": { params: Record<string, never>; result: JiraView };
  /** Does it still work? */
  "jira.check": { params: Record<string, never>; result: JiraView };
  /** Everyone's tickets on a board. The user's own ones on each board are in `automations.connected`. */
  "jira.board": { params: { board: number }; result: BoardView };
  /** For picking one: "APP-133", "133", words of its title, or nothing for the user's own. */
  "jira.find": { params: { text: string }; result: { tickets: JiraTicket[] } };
  "jira.ticket": { params: { key: string }; result: TicketView };
  "jira.move": { params: { key: string; step: string }; result: Record<string, never> };
  /** Before a file of a chat goes on a ticket: is it there and may it be used? */
  "jira.attachable": { params: { threadId: string; path: string }; result: { name: string; size: number; hash: string } };
  "jira.attach": { params: { key: string; threadId: string; path: string; /** As it was shown. */ hash: string }; result: Record<string, never> };
  "jira.comment": { params: { key: string; text: string }; result: Record<string, never> };
  /** The ticket this chat is about. */
  "ticket.of": { params: { threadId: string }; result: { ticket: TicketLink | null } };
  /** `key` null = it is about no ticket. */
  "ticket.link": { params: { threadId: string; key: string | null }; result: { ticket: TicketLink | null } };
  /** Chats with a ticket: its number by chat. */
  "ticket.chats": { params: Record<string, never>; result: { chats: Record<string, string> } };
  /** What was added from Slack and meetings before, newest first. `search` = words in it, "" = all. */
  "contexts.list": { params: { search: string }; result: { contexts: ContextRow[] } };
  "contexts.get": { params: { id: string }; result: ContextView };
  /** Makes files of it that wait for a message, as an upload does. */
  "contexts.attach": { params: { id: string } & ContextPick; result: { files: Attachment[] } };
  /** Claude writes a short summary; it is in `contexts.get` when it is there. */
  "contexts.sum": { params: { id: string; commandId: string }; result: Record<string, never> };
  "contexts.rename": { params: { id: string; title: string }; result: Record<string, never> };
  "contexts.remove": { params: { id: string }; result: Record<string, never> };
  /** A transcript: a file in base64, or pasted text. The answer's id is for `contexts.get`; nothing is added yet. */
  "meeting.read": { params: { name: string; data: string } | { name: string; text: string }; result: { id: string } };
  "slack.get": { params: Record<string, never>; result: SlackView };
  /** Tried first; only what works is kept. The token goes to the Keychain. */
  "slack.connect": { params: { token: string }; result: SlackView };
  "slack.disconnect": { params: Record<string, never>; result: SlackView };
  "slack.check": { params: Record<string, never>; result: SlackView };
  "slack.channels": { params: { text: string }; result: { channels: SlackChannel[] } };
  "slack.search": { params: { text: string }; result: { found: SlackFound[] } };
  /** A thread by a link to one of its messages, or a stretch of a channel (ISO times). Read only. */
  "slack.read": { params: { link: string } | { channel: string; since: string; until: string | null }; result: { id: string } };
  "google.get": { params: Record<string, never>; result: GoogleView };
  /** The address of Google's sign-in page. `clientId` null = the client that is known. */
  "google.start": { params: { clientId: string; secret: string } | { clientId: null }; result: { url: string } };
  "google.disconnect": { params: Record<string, never>; result: GoogleView };
  "google.check": { params: Record<string, never>; result: GoogleView };
  /** What Google Meet saved, newest first. */
  "google.transcripts": { params: { next: string | null }; result: GoogleTranscripts };
  "google.read": { params: { id: string }; result: { id: string } };
  /** The user's own tool servers. */
  "tools.list": { params: Record<string, never>; result: ToolServerList };
  /** Pasted settings, a command or an address, as fields to look at. Nothing is kept. */
  "tools.read": { params: { text: string }; result: { tools: ToolServerFields[] } };
  /** `id` null = a new one. A secret value of null = keep the one that is there. */
  "tools.save": { params: { id: string | null; fields: ToolServerFields }; result: ToolServer };
  "tools.turn": { params: { id: string; on: boolean }; result: ToolServer };
  /** Really starts or calls it. */
  "tools.test": { params: { id: string }; result: ToolServer };
  /** How it went in the chats: the newest uses, and how many worked. */
  "tools.calls": { params: { id: string }; result: ToolCalls };
  "tools.remove": { params: { id: string }; result: Record<string, never> };
  /** Plugins and skills the user added, and what their Claude Code has. */
  "plugins.list": { params: Record<string, never>; result: PluginList };
  /** Reads what is at an address, in a folder or in pasted settings. Nothing is added. */
  "plugins.look": { params: { text: string }; result: Looked };
  "plugins.add": { params: { look: string; keys: string[] }; result: Added };
  "plugins.addFound": { params: { key: string }; result: Added };
  /** The same again, as it is at its place now. */
  "plugins.renew": { params: { id: string }; result: Added };
  "plugins.turn": { params: { id: string; on: boolean }; result: PluginList };
  /** `values` by the name of the setting; a secret that is null stays as it is, an empty one is taken away. */
  "plugins.save": { params: { id: string; values: Record<string, string | null> }; result: PluginList };
  /** Answers when it ended. `threadId` null = in an empty folder. `run` = an id of the page, to stop it with. */
  "plugins.run": { params: { id: string; command: string; text: string; threadId: string | null; run: string }; result: CommandSaid };
  "plugins.stop": { params: { run: string }; result: Record<string, never> };
  "plugins.remove": { params: { id: string }; result: Record<string, never> };
  /** `projectId` null = only the agents for every repo. In a picker show the ones with `used` and `pick`. */
  "agents.list": { params: { projectId: string | null }; result: AgentList };
  "agents.get": { params: { projectId: string | null; agent: AgentRef }; result: Agent };
  /** `version` = the one that was opened, null = a new agent. */
  "agents.save": { params: { projectId: string | null; agent: AgentRef; fields: AgentFields; version: string | null }; result: AgentSaved };
  /** Claude writes one from a sentence; nothing is saved. `before` = the job whose agent should be written again, with `change`. */
  "agents.write": { params: { commandId: string; projectId: string | null; asked: { text: string; place: AgentAsked["place"]; before?: string; change?: string } }; result: Job<AgentAsked, AgentDraft> };
  /** The last one that was not saved or thrown away. */
  "agents.written": { params: { projectId: string | null }; result: { job: Job<AgentAsked, AgentDraft> | null } };
  "skills.list": { params: { projectId: string | null }; result: SkillList };
  /** What a chat knows from the start, by name. */
  "given.get": { params: { threadId: string }; result: Given };
  "given.preview": { params: { projectId: string; agent: string | null }; result: Given };
  "jobs.stop": { params: { id: string }; result: Record<string, never> };
  "jobs.forget": { params: { id: string }; result: Record<string, never> };
  "agents.remove": { params: { projectId: string | null; agent: AgentRef; version: string }; result: { removed: boolean; theirs: Agent | null } };
  /** `projectId` null = only the ones for every repo. */
  /** The repos of the team rules repo and what they share. Without one: `folder` null. */
  "repos.map": { params: Record<string, never>; result: MapView };
  /** Are the pages about each repo still true, what Claude makes of it, and which notes wait. Looks only on this computer. */
  "repos.state": { params: Record<string, never>; result: RepoState };
  /** Claude reads what changed since the pages of a repo were written. Nothing is sent. */
  "repos.update": { params: { commandId: string; name: string }; result: Job<null, RepoUpdate> };
  /** Opens a pull request in the skills repo with it. */
  "repos.sendUpdate": { params: { commandId: string; id: string }; result: { url: string } };
  /** What of the skills repo Claude Code has in the terminal. */
  "terminal.view": { params: Record<string, never>; result: TerminalView };
  /** What it would change to have exactly the parts in `want`; changes nothing. `update` = with the scripts as they are in the skills repo now. */
  "terminal.plan": { params: { want: string[]; update: boolean }; result: TerminalPlan };
  /** Does what `terminal.plan` showed, and only that. */
  "terminal.apply": { params: { want: string[]; update: boolean; version: string }; result: TerminalView };
  "rules.list": { params: { projectId: string | null }; result: RuleList };
  /** How many rule files hold in this repo, for "N rules apply". */
  "rules.count": { params: { projectId: string | null }; result: { count: number } };
  /** How the folder of the team rules repo stands against GitHub. */
  "rules.newest": { params: Record<string, never>; result: RulesNews };
  /** Brings in what colleagues changed, now. */
  "rules.getNewest": { params: Record<string, never>; result: RulesNews };
  "rules.get": { params: { projectId: string | null; rule: RuleRef }; result: RuleFile };
  /** `version` = the one that was opened, null = a new file. */
  "rules.save": { params: { projectId: string | null; rule: RuleRef; fields: RuleFields; version: string | null }; result: RuleSaved };
  "rules.remove": { params: { projectId: string | null; rule: RuleRef; version: string }; result: { removed: boolean; theirs: RuleFile | null } };
  /** Asks the rule writer; nothing is written. `before` = the job whose lines should be written again, with `change`. */
  "rules.ask": { params: { commandId: string; projectId: string | null; asked: { kind: RuleAsked["kind"]; text: string; everyRepo?: boolean; before?: string; change?: string } }; result: Job<RuleAsked, RuleIdea> };
  /** The talk with the rule writer, oldest first. */
  "rules.talk": { params: { projectId: string | null }; result: { jobs: Job<RuleAsked, RuleIdea>[] } };
  /** Writes the lines it proposed (`n` = which file) at the end of their file. */
  "rules.add": { params: { id: string; n: number }; result: { rule: RuleRef; notes: string[] } };
  /** Pages about this repo in the team rules repo, when there are none yet. */
  "docs.view": { params: { projectId: string }; result: DocsView };
  /** Claude writes them, to read. */
  "docs.write": { params: { commandId: string; projectId: string }; result: Job<null, DocsDraft> };
  /** Opens the pull request with them. */
  "docs.send": { params: { commandId: string; id: string }; result: { url: string } };
  /** `projectId` null = only the ones for every repo. */
  "guardrails.list": { params: { projectId: string | null }; result: GuardrailList };
  /** `id` null = a new one. Not saved = it would stop everything; send `sure` after asking the user. */
  "guardrails.save": { params: { projectId: string | null; id: string | null; level: GuardLevel; rule: string; sure: boolean }; result: { saved: boolean } };
  "guardrails.remove": { params: { projectId: string | null; id: string }; result: Record<string, never> };
  "guardrails.test": { params: { projectId: string | null; action: string; /** Null = what holds for every agent. */ agent?: string | null }; result: GuardVerdict };
  "guardrails.stopped": { params: Record<string, never>; result: { stopped: StoppedAction[] } };
  "automations.list": { params: Record<string, never>; result: AutomationsView };
  /** Tickets and pull requests the user is part of, as last read. Reads again when that was a while ago; the page is told. */
  "automations.connected": { params: Record<string, never>; result: Connected };
  /** Reads them now. */
  "automations.refresh": { params: Record<string, never>; result: Connected };
  /** Null = the app does not follow it: of others, or finished long ago. */
  "automations.watched": { params: { key: string }; result: { view: WatchedView | null } };
  /** What agents do now, and what was finished since midnight. */
  "automations.today": { params: Record<string, never>; result: TodayView };
  /** Chats an automation began, by id, with its name. */
  "automations.began": { params: Record<string, never>; result: { chats: Record<string, string> } };
  /** What only the user can do: for the left bar, the Inbox and the automations. */
  "automations.needs": { params: Record<string, never>; result: NeedsView };
  "reviews.about": { params: { key: string }; result: PullAbout };
  /** `pull` = its key in the list, or a link to it. Also reads one again. */
  "reviews.start": { params: { pull: string; commandId: string }; result: { key: string } };
  "reviews.stop": { params: { key: string }; result: Record<string, never> };
  "reviews.changes": { params: { key: string }; result: PullChanges };
  /** One file at the commit that is looked at. */
  "reviews.file": { params: { key: string; headSha: string; path: string; whole?: boolean }; result: FileDiff };
  /** Comments that were not sent: the user's, and where those of the review `id` stand at that commit (null = their lines are gone). */
  "reviews.notes": { params: { key: string; headSha: string; id: string | null }; result: { drafts: PullDraft[]; found: Record<string, CodePlace | null> } };
  /** Comments on lines that stand on GitHub. */
  "reviews.remarks": { params: { key: string }; result: { remarks: PullRemark[] } };
  /** Keeps a comment on this computer; of a known one only the words change. */
  "reviews.write": { params: { key: string; headSha: string; id: string; path: string; place: CodePlace; text: string }; result: Record<string, never> };
  "reviews.remove": { params: { key: string; id: string }; result: Record<string, never> };
  /** Other words in a comment of the Reviewer. */
  "reviews.reword": { params: { id: string; commentId: string; text: string }; result: Record<string, never> };
  /** These three write on GitHub, in the user's name. */
  "reviews.reply": { params: { key: string; to: string; text: string; commandId: string }; result: Record<string, never> };
  "reviews.send": { params: { key: string; headSha: string; choice: "approve" | "changes" | "comment"; text: string; draftIds: string[]; commandId: string }; result: Record<string, never> };
  "reviews.sendOne": { params: { key: string; headSha: string; id: string; commandId: string }; result: Record<string, never> };
  /** The branch in a chat, to change it by hand in Code. */
  "reviews.open": { params: { key: string }; result: { threadId: string } };
  /** A chat makes these changes on the branch of the pull request. Nothing is pushed. `id` = the review, when there is one. */
  "reviews.fix": { params: { key: string; id: string | null; headSha: string; commentIds: string[]; draftIds: string[]; lines: { path: string; place: CodePlace } | null; /** In the user's words, may be empty. */ wish: string; commandId: string }; result: { threadId: string } };
  "reviews.fixed": { params: { id: string }; result: { fix: ReviewFix | null } };
  "automations.turn": { params: { id: string; on: boolean }; result: AutomationsView };
  /** `id` null = a new one, off. Of a built-in one only what, where and stop change. */
  "automations.save": { params: { id: string | null; commandId: string; fields: AutomationFields | Automation }; result: AutomationsView & { saved: string } };
  "automations.remove": { params: { id: string }; result: AutomationsView };
  /** Once, for the newest thing it fits. */
  "automations.run": { params: { id: string; commandId: string }; result: { said: string; started: boolean } };
  /** One run that waits, or works outside of a chat. */
  "automations.stop": { params: { id: string }; result: Record<string, never> };
  /** Draft a reply to the last message there. */
  "automations.reply": { params: { key: string; commandId: string }; result: Record<string, never> };
  /** Claude turns a sentence into when, what and where; nothing is saved. */
  "automations.write": { params: { commandId: string; text: string }; result: Job<{ text: string }, AutomationDraft> };
  "automations.written": { params: Record<string, never>; result: { job: Job<{ text: string }, AutomationDraft> | null } };
  /** The pull request of the chat's branch, and how the branch stands. */
  "pull.get": { params: { threadId: string; repo?: string }; result: PullView };
  /** Sends the branch and opens it. `existed` = there was one already. */
  "pull.open": { params: { threadId: string; repo?: string; title: string; text: string; draft: boolean; commandId: string; sure?: boolean }; result: { number: number; existed: boolean } | OwnGoAlong };
  /** `account` = the one that sent it. */
  "pull.push": { params: { threadId: string; repo?: string; sure?: boolean }; result: { account: string | null } | OwnGoAlong };
  /** `number` = another one than the chat's own, here and below. */
  "pull.ready": { params: { threadId: string; repo?: string; number?: number }; result: Record<string, never> };
  "pull.rerun": { params: { threadId: string; repo?: string; number?: number; commandId: string }; result: Record<string, never> };
  /** `to` null = under the pull request. */
  "pull.reply": { params: { threadId: string; repo?: string; number?: number; to: string | null; text: string; commandId: string }; result: Record<string, never> };
  /** `headSha` = what the user looked at. */
  "pull.merge": { params: { threadId: string; repo?: string; number?: number; style: MergeStyle; headSha: string; commandId: string }; result: Record<string, never> };
  /** Claude drafts an answer to a comment, or says what has to change. Nothing is sent. */
  "pull.answer": { params: { threadId: string; repo?: string; comment: string; commandId: string }; result: Record<string, never> };
  /** Forget what Claude said about it. */
  "pull.leave": { params: { threadId: string; repo?: string; comment: string }; result: Record<string, never> };
  /** The comment becomes a message in the chat. */
  "pull.change": { params: { threadId: string; repo?: string; comment: string; commandId: string }; result: Record<string, never> };
  "pull.fix": { params: { threadId: string; repo?: string; task: PullTask; commandId: string }; result: Record<string, never> };
  /** What others pushed comes into the chat's folder. `asked` = Claude puts it together. */
  "pull.take": { params: { threadId: string; repo?: string; commandId: string }; result: { asked: boolean } };
  /** After the merge: the folder of the branch goes, never with work in it that is nowhere else. */
  "pull.putAway": { params: { threadId: string }; result: PutAway };
  /** All open ones of the chat's repo, and the branches without one. */
  /** The user wants the newest: the next look asks GitHub. */
  "pull.again": { params: { threadId: string; repo?: string; number?: number | null }; result: Record<string, never> };
  "pull.list": { params: { threadId: string; repo?: string }; result: RepoPulls };
  /** The next page of the open ones, or (`find` not "") those that fit it, also when the list doesn't have them yet. `after` = `next` of the page before. */
  "pull.more": { params: { threadId: string; repo?: string; /** Not said = the open ones. */ state?: "open" | "merged" | "closed"; find: string; after: string | null }; result: MorePulls };
  /** The first `most` branches without one that fit `find`. */
  "pull.branches": { params: { threadId: string; repo?: string; find: string; most: number }; result: Pick<RepoPulls, "branches" | "moreBranches"> };
  "pull.one": { params: { threadId: string; repo?: string; number: number }; result: OnePull };
  /** What a new one from this branch would send. `base` null = into the main branch. */
  "pull.from": { params: { threadId: string; repo?: string; branch: string; base: string | null }; result: NewFrom };
  /** Pushes what is only here, then opens it. `head` = the newest commit the user saw. */
  "pull.openFrom": { params: { threadId: string; repo?: string; branch: string; base: string; head: string; title: string; text: string; draft: boolean; commandId: string; sure?: boolean }; result: { number: number; existed: boolean } | OwnGoAlong };
  /** Claude writes title and text; nothing is sent. Changes come as topic "jobs". */
  "pull.write": { params: { threadId: string; repo?: string; branch: string; base: string; commandId: string }; result: Job<null, PullWords> };
  "pull.written": { params: { threadId: string; repo?: string; branch: string }; result: { job: Job<null, PullWords> | null } };
  /** `headSha` = its newest commit as the page knows it. Oldest first, the newest hundred; `before` = `older` of the page before. */
  "pull.commits": { params: { threadId: string; repo?: string; number: number; headSha: string; before?: string }; result: { commits: PullCommit[]; older: string | null } };
  "pull.revisions": { params: { threadId: string; repo?: string; number: number; headSha: string }; result: Revisions };
  "pull.changes": { params: { threadId: string; repo?: string; number: number; headSha: string; part: PullPart }; result: PartChanges };
  "pull.file": { params: { threadId: string; repo?: string; number: number; headSha: string; part: PullPart; path: string; whole?: boolean }; result: FileDiff };
  /** What is asked about, as a file for the next message. */
  "pull.attach": { params: { threadId: string; repo?: string; number: number; headSha: string; part: PullPart }; result: { file: Attachment } };
  /** Of one chat, or all. `deleted` = those that can be brought back. */
  "artifacts.list": { params: { threadId: string | null; deleted: boolean }; result: { artifacts: ArtifactRow[] } };
  /** `version` null = the newest. */
  "artifacts.get": { params: { id: string; version: number | null }; result: ArtifactView };
  /** `data` in base64. */
  "artifacts.files": { params: { id: string; version: number }; result: { files: (ArtifactFile & { data: string })[] } };
  /** What Claude writes in this chat right now. */
  "artifacts.writing": { params: { threadId: string }; result: { writing: ArtifactWriting[] } };
  /** Its text from the letter `from` on; `turn` = the one the page has, 0 = nothing yet. Null = it is over. */
  "artifacts.writingText": { params: { threadId: string; callId: string; turn: number; from: number }; result: { more: ArtifactMore | null } };
  /** One made of a component, put together for the closed frame. */
  "artifacts.page": { params: { id: string; version: number }; result: ArtifactPage };
  /** The port of the closed frame. */
  "artifacts.frame": { params: Record<string, never>; result: { port: number } };
  /** `base` = the version it was changed from; `over` = also when there is a newer one. */
  "artifacts.save": { params: { id: string; text: string; base: number; over: boolean; commandId: string }; result: ArtifactSaved };
  "artifacts.goBack": { params: { id: string; version: number; commandId: string }; result: ArtifactSaved };
  "artifacts.rename": { params: { id: string; title: string }; result: Record<string, never> };
  "artifacts.pin": { params: { id: string; on: boolean }; result: Record<string, never> };
  "artifacts.remove": { params: { id: string }; result: Record<string, never> };
  "artifacts.bringBack": { params: { id: string }; result: Record<string, never> };
  /** How it looks, as a PNG in base64. */
  "artifacts.keepPicture": { params: { id: string; version: number; dark: boolean; data: string }; result: Record<string, never> };
  /** A new file in the chat's folder, with these bytes in base64. */
  "artifacts.kept": { params: { id: string }; result: { kept: Record<string, string> } };
  /** What somebody did inside it, as a whole. */
  "artifacts.keep": { params: { id: string; kept: Record<string, string> }; result: Record<string, never> };
  "artifacts.toRepo": { params: { threadId: string; path: string; data: string }; result: Record<string, never> };
  /** Goes to Claude as a message. `spot` = the place that was marked. */
  "artifacts.comment": { params: { threadId: string; id: string; version: number; spot: ArtifactSpot | null; text: string; commandId: string }; result: Record<string, never> };
  /** What the next agent should know, written while this chat's branch was worked on. Goes into the team's pages after the merge. */
  "notes.list": { params: { threadId: string }; result: { notes: RepoNote[] } };
  /** `id` = a new one from the page, or the one to change. */
  "notes.save": { params: { threadId: string; id: string; text: string }; result: RepoNote };
  "notes.remove": { params: { id: string }; result: Record<string, never> };
  /** Numbers for the left bar. */
  "team.counts": { params: Record<string, never>; result: { automations: number } };
  /** Everything about the user from GitHub, Jira and their agents, one line for each thing. */
  "inbox.feed": { params: Record<string, never>; result: FeedView };
  /** What was said about something that has no page here: an issue, a discussion. */
  "inbox.about": { params: { key: string }; result: { events: WatchedEvent[] } };
  /** Only here, nothing on GitHub or in Jira. `archive` = out of the list until something new happens there. */
  "inbox.mark": { params: { keys: string[]; how: FeedMark }; result: Record<string, never> };
  /** What waits for the user, most dangerous first. */
  "decision.list": { params: Record<string, never>; result: { open: DecisionRow[] } };
  /** Also one that is answered or gone. */
  "decision.get": { params: { id: string }; result: DecisionRow };
  "decision.answer": { params: { commandId: string; id: string; answer: DecisionAnswer }; result: DecisionRow };
}

/** What a `changed` frame can be about. */
export type TeamChanged = "automations" | "inbox" | "settings" | "agents" | "rules" | "guardrails" | "decisions" | "jira" | "tickets" | "tools" | "jobs" | "pulls" | "artifacts" | "writing" | "contexts" | "slack" | "google" | "databases";
