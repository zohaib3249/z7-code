import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { atText, type Hold } from "../../../../shared/limits.ts";
import { pageOf, readPicked } from "../../../../shared/pageComment.ts";
import { JOBS } from "../../../../shared/commands.ts";
import { SHORTEN } from "../../../../shared/context.ts";
import { openQuestion } from "../../../../shared/openQuestion.ts";
import { WITHOUT_REPO } from "../../../../shared/withoutRepo.ts";
import { planOf } from "../../../../shared/plan.ts";
import type { Allowance, ChatMode, HelperPayload, LineComment, PluginCommand, PluginRow, Run, When } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { programOf } from "../../logic/models.ts";
import { type Doing, heldText } from "../../logic/limits.ts";
import { rememberAccount } from "../../logic/lastAccount.ts";
import { chatHref, HREF, newChatHref } from "../../logic/route.ts";
import { picksOf } from "../../logic/picks.ts";
import { isActive } from "../../logic/timeline.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { pickable } from "../AgentPicker.tsx";
import { Button, Dialog, ErrorText, IconButton, Link } from "../bits.tsx";
import { AddContext, SlackOffers } from "../context/AddContext.tsx";
import { goTo, useAction, useAnswer, useConnection, useNow } from "../hooks.ts";
import { OpenElsewhere, useOpenIn } from "./Elsewhere.tsx";
import { UsageLine } from "./Usage.tsx";
import { RunCommand } from "../skills/PluginParts.tsx";
import { FreeMark } from "../Free.tsx";
import { RawDialog } from "./RawDialog.tsx";
import { GivenDialog } from "../skills/GivenDialog.tsx";
import { LaterRows, SendLater } from "./Later.tsx";
import { ProgramRows } from "./Programs.tsx";
import { ContextLine } from "./ContextLine.tsx";
import { LimitLine } from "./LimitLine.tsx";
import { MessageCard } from "./MessageCard.tsx";
import { providerOf, PROVIDERS } from "../../../../shared/providers.ts";
import { ModelPicker, useProviders } from "../ModelPicker.tsx";

const askFor = (who: string): Record<ChatMode, string> => ({ auto: `Tell ${who} what to change`, brainstorm: "Say what you think", plan: `Tell ${who} what to work out`, investigate: "Ask what you want to know", debug: "Say what goes wrong" });

/** Below the chat: what waits, the message box, and what this chat may and used. */
export function Write({ client, data, repoId, draft, connected, byItself, halt }: { client: WsClient; data: ThreadData; /** What the server knows the repo by. */ repoId: string; draft: ChatDraft; connected: boolean; /** It goes on without the user. */ byItself: boolean; /** The buttons that stop, hold and continue. Null = nothing runs. */ halt: ReactNode }) {
  const who = useWho();
  const { thread, runs, items } = data;
  const s = useSyncExternalStore(draft.onChange, draft.getState);
  const plain = thread.projectId === WITHOUT_REPO;
  /** Enough to send: while agents work hard the chat may be catching up, and a message need not wait for that. */
  const open = useConnection(client) === "open";
  const agents = useAnswer(client, "agents.list", { projectId: plain ? null : repoId }, ["agents", "settings"]);
  const written = useAnswer(client, "comments.list", { threadId: thread.id }, ["comments"]).data;
  const comments = written ? [...written.comments, ...written.beside] : [];
  const providers = useProviders(client);
  const program = programOf(providers, thread.model);
  const way = useAction({ again: true });
  const waiting = runs.filter((r) => r.status === "queued").sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
  const running = runs.some(isActive);
  /** Then the main agent is free, and what the user writes goes into this answer. */
  const atWork = running ? items.filter((i) => i.type === "subagent" && i.status === "running" && i.parentItemId === null) : [];
  const agentsWork = atWork.length > 0;
  const { openIn, refresh } = useOpenIn(client, thread, running);
  const set = (patch: { mode?: typeof thread.mode; agent?: string | null }) => way.run(() => client.request("thread.set", { threadId: thread.id, mode: patch.mode ?? thread.mode ?? "auto", agent: patch.agent === undefined ? thread.agentType : patch.agent }));
  const findFiles = useCallback(async (query: string) => (await client.request("files.find", { of: { threadId: thread.id }, query })).found, [client, thread.id]);
  const skills = useAnswer(client, "skills.list", { projectId: plain ? null : repoId }, ["agents", "settings", "repos"]).data?.skills.filter((s) => s.used);
  const shown = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings;
  const saved = shown?.savedMessages;
  const shorten = () => void way.run(() => client.request("thread.send", { commandId: crypto.randomUUID(), threadId: thread.id, text: SHORTEN, attachments: [], comments: [] }));
  const commands = [
    { name: "compact", about: "Make the chat shorter, so more fits in", run: shorten },
    { name: "new", about: plain ? "Start another chat" : "Start another chat in this repo", run: () => goTo(newChatHref(thread.projectId)) },
    { name: "fork", about: "A second chat that knows everything up to here", run: () => void way.run(async () => goTo(chatHref((await client.request("thread.fork", { threadId: thread.id, runId: null })).threadId))) },
  ];
  const plugins = useAnswer(client, "plugins.list", {}, ["agents", "tools"]).data?.plugins.filter((p) => p.on);
  const [ofPlugin, setOfPlugin] = useState<{ plugin: PluginRow; command: PluginCommand; start: string | null } | null>(null);
  const taken = new Set([...commands, ...JOBS, ...(skills ?? [])].map((c) => c.name));
  const ofPlugins = (plugins ?? []).flatMap((plugin) => plugin.commands.filter((c) => !taken.has(c.name)).map((command) => ({ plugin, command })));
  // What is written while Claude itself asks is the answer.
  const question = openQuestion(items);
  /** Where the chat has the message that is written. The page may have been closed before it heard that it arrived. */
  const like = items.filter((i) => i.type === "user_message" && i.text === s.text && ((i.payload as { attachments?: unknown[] } | null)?.attachments?.length ?? 0) === s.files.length);
  useEffect(() => {
    if (connected) draft.arrived(like);
  });
  const sendLater = (when: When) =>
    void draft.send(
      { mode: thread.mode ?? "auto", agent: thread.agentType },
      async ({ commandId, text, attachments }) => {
        await client.request("later.add", { commandId, threadId: thread.id, text, attachments, comments: comments.map((c) => c.id), when });
      },
      [...comments.map((c) => c.id), JSON.stringify(when)],
    );
  const send = () => {
    const [, name, rest = ""] = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(s.text.trim()) ?? [];
    const own = question || s.files.length + comments.length > 0 ? undefined : ofPlugins.find((c) => c.command.name === name);
    if (own) {
      draft.change({ text: "" });
      return setOfPlugin({ ...own, start: rest });
    }
    void draft.send(
      { mode: thread.mode ?? "auto", agent: thread.agentType },
      async ({ commandId, text, attachments }) => {
        await client.request("thread.send", { commandId, threadId: thread.id, text, attachments, comments: comments.map((c) => c.id), ...(question ? { picked: picksOf(question.id) } : {}) });
      },
      comments.map((c) => c.id),
      { ids: like.map((i) => i.id), after: items.at(-1)?.position ?? 0 },
    );
  };
  const archived = thread.archivedAt !== null;
  const last = runs.findLast((r) => r.status !== "queued" && r.status !== "cancelled");
  const hold = useAnswer(client, "limits.chat", { threadId: thread.id }, ["limits", "settings"]).data?.hold ?? null;
  const isShort = useAnswer(client, "computer.get", {}, ["computer"]).data?.line?.past === "memory";
  const limited = last?.errorClass === "usage_limit" && last.usageLimitResetAt !== null && Date.parse(last.usageLimitResetAt) > Date.now() && providerOf(last.model) === providerOf(thread.model);
  const whyOf = (r: Run): keyof typeof WHY => (r.queueHeld ? "held" : running ? "answer" : hold ? "stopped" : limited ? "limit" : openIn ? "elsewhere" : isShort ? "memory" : "others");
  const inLine = waiting.some((r) => whyOf(r) === "others");
  const forWhat = useAnswer(client, "waiting.why", inLine ? { threadId: thread.id } : null, ["files", "limits", "settings"]).data;
  const words = (why: keyof typeof WHY): string => (why === "others" && forWhat?.most ? `Waits because ${forWhat.most} ${forWhat.most === 1 ? "chat works" : "chats work"} already. You can allow more under Limits` : why === "limit" ? `Sent by itself ${atText(last!.usageLimitResetAt!, Date.now())}, when the limit resets` : WHY[why]);
  /** The chat that works in the same folder. Only the user may let both. */
  const beside = inLine ? (forWhat?.chat ?? null) : null;
  const oneWhy = waiting.every((r) => whyOf(r) === whyOf(waiting[0]!));
  return (
    <div className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-2 px-5 pt-2 pb-3">
      <LaterRows client={client} threadId={thread.id} connected={connected} />
      <ProgramRows client={client} threadId={thread.id} connected={connected} />
      {waiting.length > 0 && (
        <section aria-label="Waiting messages" className="rounded-md border border-line text-sm">
          <h2 className="px-3 pt-2 text-xs text-quiet">{waiting.length === 1 ? "1 message waits" : `${waiting.length} messages wait`}{oneWhy && !beside && `. ${words(whyOf(waiting[0]!))}`}</h2>
          {beside && <WorkBeside client={client} run={waiting.find((r) => whyOf(r) === "others")!} other={beside} connected={connected} />}
          <ol className="max-h-[35vh] divide-y divide-line overflow-y-auto">
            {waiting.map((r) => (
              <Waiting key={r.id} client={client} run={r} text={items.find((i) => i.id === r.userItemId)?.text ?? ""} why={whyOf(r)} words={words(whyOf(r))} told={oneWhy} asked={beside !== null} connected={connected} />
            ))}
          </ol>
        </section>
      )}
      {hold && !archived && <Held client={client} threadId={thread.id} hold={hold} doing={question ? "asks" : running ? "works" : "still"} told={!running && last?.errorClass === "usage_limit"} connected={connected} />}
      {limited && !hold && !running && !archived && <Limited client={client} run={last} who={PROVIDERS[providerOf(last.model)]} connected={connected} />}
      {openIn && !archived && <OpenElsewhere client={client} threadId={thread.id} openIn={openIn} connected={connected} onDone={refresh} />}
      <ErrorText>{s.error ?? way.error}</ErrorText>
      {archived ? (
        <Unarchive client={client} threadId={thread.id} />
      ) : (
        <>
        <div className="@container flex min-h-6 flex-wrap items-center justify-center gap-x-2">
          <LimitLine client={client} provider={program.id} of={{ threadId: thread.id }} working={running} />
          <ContextLine client={client} threadId={thread.id} provider={program.id} working={running} onShorten={shorten} />
        </div>
        <MessageCard
          small
          halt={halt}
          atWork={running}
          text={s.text}
          onText={(text) => draft.change({ text })}
          placeholder={question ? "Or answer in your own words" : byItself ? "Step in at any time" : running && agentsWork ? `Write any time. ${who} gets it now, its agents go on` : running ? `Write the next message. ${who} gets it after this answer` : limited && !hold && last.stopRequestedAt === null && program.id === "claude" ? "Write the next message. It is sent when the limit resets" : thread.mode === "plan" && items.some((i) => i.type === "proposed_plan") ? "Ask for a change to the plan" : askFor(who)[thread.mode ?? "auto"]}
          sending={s.sending}
          files={s.files}
          adding={s.adding}
          onFiles={(files) => void draft.add(files)}
          onRemoveFile={(id) => draft.remove(id)}
          plain={plain}
          mode={thread.mode}
          modes={program.modes}
          onMode={(mode) => void set({ mode })}
          agents={pickable(agents.data)}
          agent={thread.agentType}
          agentTitle={thread.agentSnapshot?.title ?? who}
          onAgent={(agent) => void set({ agent })}
          canSend={draft.isReady(comments.length > 0) && open}
          onSend={send}
          label="Send"
          model={<ModelPicker side="up" client={client} account={thread.account} onAccount={thread.partOf === null ? (account) => void way.run(async () => {
            await client.request("thread.account", { threadId: thread.id, account });
            rememberAccount(providerOf(thread.model), account);
          }) : undefined} providers={providers} model={thread.model} effort={thread.effort} mode={thread.mode} disabled={!connected} onPick={(model, effort, mode) =>
            void way.run(async () => {
              if (mode) await client.request("thread.set", { threadId: thread.id, mode, agent: thread.agentType });
              await client.request("thread.model", { threadId: thread.id, model, effort });
            })
          } />}
          later={<SendLater client={client} threadId={thread.id} canSend={draft.isReady(comments.length > 0) && !s.sending} connected={connected} programs={!plain && thread.interactionMode !== "plan"} onPick={sendLater} />}
          extra={
            <>
              {comments.length > 0 && <CommentChips client={client} threadId={thread.id} comments={comments} />}
              <SlackOffers client={client} text={s.text} files={s.files} disabled={s.sending} onAdd={(files) => draft.take(files)} />
            </>
          }
          adds={<AddContext client={client} disabled={s.sending} onAdd={(files) => draft.take(files)} />}
          findFiles={plain ? undefined : findFiles}
          saved={saved}
          skills={skills}
          commands={[...commands, ...ofPlugins.map(({ plugin, command }) => ({ name: command.name, about: `${command.about} (${plugin.title})`, run: () => setOfPlugin({ plugin, command, start: null }) }))]}
        />
        </>
      )}
      {ofPlugin && <RunCommand client={client} plugin={ofPlugin.plugin} command={ofPlugin.command} chat={thread.id} start={ofPlugin.start} onUse={(output) => draft.change({ text: [draft.getState().text.trimEnd(), output].filter(Boolean).join("\n\n") })} onClose={() => setOfPlugin(null)} />}
      <div className="flex min-h-5 flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-quiet">
        {!open && !archived && <NotYet draft={draft} />}
        {s.sending && !connected && <span className="text-ask">This is sent as soon as the connection is back.</span>}
        <UsageLine client={client} data={data} />
        <FreeMark client={client} />
        <GivenLink client={client} threadId={thread.id} raw={shown?.rawContext === true} name={PROVIDERS[providerOf(thread.model)]} />
        <Allowed client={client} threadId={thread.id} />
      </div>
    </div>
  );
}

/** While there is no connection: why what is written can't be sent. */
export function NotYet({ draft }: { draft: ChatDraft }) {
  const { sending } = useSyncExternalStore(draft.onChange, draft.getState);
  if (sending || !draft.isReady()) return null;
  return (
    <span role="status" className="animate-late text-ask">
      Not connected, so this can’t be sent yet. What you wrote stays here.
    </span>
  );
}

function Unarchive({ client, threadId }: { client: WsClient; threadId: string }) {
  const back = useAction({ again: true });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
      <p className="text-quiet">This chat is archived.</p>
      <ErrorText>{back.error}</ErrorText>
      <Button disabled={back.phase !== "ready"} onClick={() => void back.run(() => client.request("thread.archive", { threadId, archived: false }))}>
        Bring it back
      </Button>
    </div>
  );
}

/** The plan is used up: when it resets, and whether this chat then goes on by itself. */
function Limited({ client, run, who, connected }: { client: WsClient; run: Run; who: string; connected: boolean }) {
  const action = useAction({ again: true });
  const forAll = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings.goOnAfterReset;
  const now = useNow(30_000);
  const at = run.usageLimitResetAt!;
  if (forAll === undefined || Date.parse(at) <= now) return null;
  const goes = run.stopRequestedAt === null && (forAll || run.goesOn === true);
  const threadId = run.threadId;
  return (
    <section aria-label="Usage limit reached" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-line py-1.5 pr-1.5 pl-3 text-sm">
      <p role="status" className="min-w-0 flex-[1_1_260px]">
        {`${who}’s usage limit is reached. It resets ${atText(at, now)}. `}
        <span className="text-quiet">{goes ? "This chat then resumes by itself." : "This chat stays stopped until you say so."}</span>
      </p>
      <ErrorText>{action.error}</ErrorText>
      <GoOnElsewhere client={client} threadId={threadId} connected={connected} />
      <Button disabled={action.phase !== "ready" || !connected} onClick={() => void action.run(() => (goes ? client.request("thread.stop", { threadId }) : client.request("limits.resume", { threadId })))}>
        {goes ? "Don’t resume by itself" : "Resume when the limit resets"}
      </Button>
    </section>
  );
}

/** Claude's plan is used up: the chat can go on with another program that has room, with all it knows. */
function GoOnElsewhere({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const action = useAction({ again: true });
  const offer = useAnswer(client, "limits.offer", { threadId }, ["limits", "settings", "providers"]).data?.offer ?? null;
  if (offer === null) return null;
  return (
    <>
      <ErrorText>{action.error}</ErrorText>
      <Button title="The chat keeps all it knows and goes on where it stopped" disabled={action.phase !== "ready" || !connected} onClick={() => void action.run(() => client.request("limits.switch", { threadId }))}>
        {`Go on with ${offer.label}`}
      </Button>
    </>
  );
}

/** Everything is stopped, so what is sent now waits too. */
function Held({ client, threadId, hold, doing, told, connected }: { client: WsClient; threadId: string; hold: Hold; doing: Doing; /** The chat ends with why. */ told: boolean; connected: boolean }) {
  const go = useAction({ again: true });
  return (
    <section aria-label="All agents are stopped" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-line py-1.5 pr-1.5 pl-3 text-sm">
      <p role="status" className="min-w-0 flex-[1_1_260px]">
        {!told && `${hold.text} `}
        <span className="text-quiet">{heldText(hold, doing, Date.now())}</span>{" "}
        <Link href={HREF.limits} className="whitespace-nowrap text-accent hover:underline">
          Open Limits
        </Link>
      </p>
      <ErrorText>{go.error}</ErrorText>
      {(hold.why === "five_hour" || hold.why === "seven_day") && <GoOnElsewhere client={client} threadId={threadId} connected={connected} />}
      <Button disabled={go.phase !== "ready" || !connected} onClick={() => void go.run(() => client.request("limits.goOn", { threadId }))}>
        Go on anyway
      </Button>
    </section>
  );
}

const WHY = {
  held: "Not sent: the chat was stopped. Press Send now when you want",
  answer: "Sent when this answer ends, or as soon as only its agents work",
  limit: "Sent by itself when the limit resets",
  stopped: "Waits until the agents go on",
  others: "Starts by itself when another chat is done or waits for you",
  memory: "Starts by itself when this computer has more memory free",
  elsewhere: "Sent by itself when the session is closed there",
};

/** Asked right when a message has to wait for a chat in the same folder. */
function WorkBeside({ client, run, other, connected }: { client: WsClient; run: Run; other: { id: string; title: string }; connected: boolean }) {
  const action = useAction({ again: true });
  return (
    <div role="group" aria-label="Let both chats work in this folder" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 pt-1 pb-2.5">
      <div className="min-w-0 flex-[1_1_300px]">
        <p>
          Another agent is working in this folder, in{" "}
          <Link href={chatHref(other.id)} className="text-accent hover:underline">
            {other.title || "another chat"}
          </Link>
          . Let this chat work here too?
        </p>
        <p className="text-quiet">You then can’t tell which agent made which change, and one can overwrite the other. If you don’t allow it, this message starts by itself when the other one is done.</p>
        <ErrorText>{action.error}</ErrorText>
      </div>
      <Button disabled={action.phase !== "ready" || !connected} onClick={() => void action.run(() => client.request("waiting.now", { threadId: run.threadId, runId: run.id }))}>
        Allow both
      </Button>
    </div>
  );
}

/** A message Claude has not got yet. */
function Waiting({ client, run, text, why, words, told, asked, connected }: { client: WsClient; run: Run; text: string; why: keyof typeof WHY; words: string; /** Why it waits is said above all of them. */ told: boolean; /** Whether it may start is asked above all of them. */ asked: boolean; connected: boolean }) {
  const [edited, setEdited] = useState<string | null>(null);
  const action = useAction({ again: true });
  const at = { threadId: run.threadId, runId: run.id };
  const off = action.phase !== "ready" || !connected;
  const save = () =>
    void action.run(async () => {
      await client.request("waiting.change", { ...at, text: edited! });
      setEdited(null);
    });
  return (
    <li className="flex flex-col gap-1.5 px-3 py-1.5">
      {edited === null ? (
        <div className="flex flex-wrap items-center justify-end gap-x-1">
          <div className="min-w-48 flex-1 py-1">
            <p className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{text || "Files and comments only"}</p>
            {!told && <p className="text-xs text-quiet">{words}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
          <Button look="quiet" className="px-2.5!" disabled={off} onClick={() => setEdited(text)}>
            Edit
          </Button>
          {!(why === "others" && asked) && why !== "memory" && why !== "elsewhere" && why !== "stopped" && (
            <Button className="px-2.5!" disabled={off} title={why === "answer" ? "Stops what is being answered, unless only its agents work" : undefined} onClick={() => void action.run(() => client.request("waiting.now", at))}>
              {why === "others" ? "Start now" : "Send now"}
            </Button>
          )}
          <IconButton icon="close" label="Delete this message" disabled={off} onClick={() => void action.run(() => client.request("waiting.remove", at))} />
          </div>
        </div>
      ) : (
        <>
          <textarea aria-label="Waiting message" autoFocus rows={2} value={edited} onChange={(e) => setEdited(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setEdited(null)} className="field-sizing-content max-h-[30vh] resize-none rounded-md bg-raised px-2.5 py-2 outline-none" />
          <div className="flex justify-end gap-2">
            <Button look="quiet" onClick={() => setEdited(null)}>
              Cancel
            </Button>
            <Button look="main" disabled={off || edited.trim() === ""} onClick={save}>
              Save
            </Button>
          </div>
        </>
      )}
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}

function CommentChips({ client, threadId, comments }: { client: WsClient; threadId: string; comments: readonly LineComment[] }) {
  return (
    <ul aria-label="Comments that go along" className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
      {comments.map((c) => (
        <li key={c.id} className="flex max-w-full items-center gap-1.5 rounded-md bg-raised py-0.5 pr-0.5 pl-2 text-sm" title={c.text}>
          {pageOf(c.path) !== null ? (
            <span className="max-w-40 truncate text-xs text-quiet">{readPicked(c.code).name}</span>
          ) : planOf(c.path) === null ? (
            <span className="shrink-0 font-mono text-xs text-quiet">
              {c.path.split("/").at(-1)}:{c.line}
            </span>
          ) : (
            <span className="shrink-0 text-xs text-quiet">Plan</span>
          )}
          <span className="max-w-48 truncate">{c.text}</span>
          <IconButton icon="close" label={planOf(c.path) === null ? `Remove the comment on ${c.path} line ${c.line}` : `Remove the comment on “${readPicked(c.code).name}”`} className="size-6!" onClick={() => void client.request("comments.remove", { threadId, id: c.id }).catch(() => {})} />
        </li>
      ))}
    </ul>
  );
}

/** What it was given at the start, or, when the user turned that on, all it has in view. */
function GivenLink({ client, threadId, raw, name }: { client: WsClient; threadId: string; raw: boolean; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="underline underline-offset-2 hover:text-ink">
        {raw ? "Raw context" : "Given at the start"}
      </button>
      {open && raw && <RawDialog client={client} threadId={threadId} name={name} onClose={() => setOpen(false)} />}
      {open && !raw && <GivenDialog client={client} of={{ threadId }} onClose={() => setOpen(false)} />}
    </>
  );
}

function Allowed({ client, threadId }: { client: WsClient; threadId: string }) {
  const who = useWho();
  const [open, setOpen] = useState(false);
  const all = useAnswer(client, "allowances.list", { threadId }, ["allowances"]).data?.allowances ?? [];
  if (all.length === 0 && !open) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="underline underline-offset-2 hover:text-ink">
        {all.length === 1 ? "1 thing is always allowed" : `${all.length} things are always allowed`}
      </button>
      {open && (
        <Dialog title="Always allowed in this chat" onClose={() => setOpen(false)}>
          <div className="flex flex-col gap-1 p-4">
            <p className="pb-2 text-sm text-quiet">{who} does these without asking you. Your guardrails still stop what they never allow.</p>
            {all.length === 0 && <p>Nothing any more. {who} asks again.</p>}
            {all.map((a) => (
              <AllowedRow key={a.id} client={client} threadId={threadId} a={a} />
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

function AllowedRow({ client, threadId, a }: { client: WsClient; threadId: string; a: Allowance }) {
  const remove = useAction();
  return (
    <div className="flex items-center gap-3 border-t border-line py-2">
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p>{(a.words.charAt(0).toUpperCase() + a.words.slice(1)).replaceAll("`", "")}</p>
        {a.example !== "" && <p className="text-xs text-quiet">First allowed for: {a.example}</p>}
        <ErrorText>{remove.error}</ErrorText>
      </div>
      <Button disabled={remove.phase !== "ready"} onClick={() => void remove.run(() => client.request("allowances.remove", { threadId, id: a.id }))}>
        Remove
      </Button>
    </div>
  );
}
