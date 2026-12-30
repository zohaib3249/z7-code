import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ChatStart } from "../../../shared/protocol.ts";
import { AGENT_OF, looksOnly } from "../../../shared/modes.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { onlyClaude, programOf, usualModel } from "../logic/models.ts";
import { ModelPicker, useProviders } from "./ModelPicker.tsx";
import { lastAccount, rememberAccount } from "../logic/lastAccount.ts";
import { MODES, type ChatDraft } from "../logic/newChat.ts";
import { providerOf, whoAnswers } from "../../../shared/providers.ts";
import { Who } from "../logic/who.ts";
import type { WsClient } from "../rpc/socket.ts";
import { pickable } from "./AgentPicker.tsx";
import { ErrorText } from "./bits.tsx";
import { LimitLine } from "./chat/LimitLine.tsx";
import { NotYet } from "./chat/Write.tsx";
import { MessageCard } from "./chat/MessageCard.tsx";
import { useAnswer, useConnection } from "./hooks.ts";
import { STOP_CHOICES } from "../logic/auto.ts";
import { Select } from "./Select.tsx";
import { FreeMark } from "./Free.tsx";
import { AddContext, SlackOffers } from "./context/AddContext.tsx";
import { DraftTicket } from "./jira/DraftTicket.tsx";

/** What to do, how, and by whom. */
export function StartCard({ client, draft, projectId, placeholder, blocked, start }: { client: WsClient; draft: ChatDraft; projectId: string; placeholder: string; /** It can't start now; the reason is on the page. */ blocked: boolean; start: (chat: ChatStart) => Promise<void> }) {
  const s = useSyncExternalStore(draft.onChange, draft.getState);
  const connected = useConnection(client) === "open";
  const settings = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings;
  /** Only a chat until a repo is connected. */
  const plain = projectId === WITHOUT_REPO;
  const agents = useAnswer(client, "agents.list", { projectId: plain ? null : projectId }, ["agents", "settings"]);
  const providers = useProviders(client);
  const findFiles = useCallback(async (query: string) => (await client.request("files.find", { of: { projectId }, query })).found, [client, projectId]);
  const skills = useAnswer(client, "skills.list", { projectId: plain ? null : projectId }, ["agents", "settings", "repos"]).data?.skills.filter((s) => s.used);
  const add = (files: File[]) => void draft.add(files);
  const all = pickable(agents.data);
  const mode = s.mode ?? settings?.startMode ?? "auto";
  const agent = (all.find((a) => a.name === s.agent) ?? all.find((a) => a.name === AGENT_OF[mode]) ?? all[0])?.name ?? null;
  const usual = usualModel(providers, all.find((a) => a.name === agent)?.model, mode);
  const program = programOf(providers, s.model ?? usual);
  const who = whoAnswers(s.model ?? usual);
  const its = providerOf(s.model ?? usual);
  const [, pickedAgain] = useState(0);
  const account = lastAccount(its);
  const can = draft.isReady() && connected && !blocked && (agents.data !== null || agents.error !== null) && settings !== undefined;
  const go = () => {
    if (!can) return;
    if (s.agent !== null && s.agent !== agent) draft.change({ agent: null }); // it was removed meanwhile
    void draft.send({ mode, agent, account }, start);
  };
  return (
    <Who value={who}>
      <div className="@container flex min-h-6 justify-center"><LimitLine client={client} provider={program.id} of={account === null ? {} : { account }} working={false} /></div>
      <MessageCard
          text={s.text}
          onText={(text) => draft.change({ text })}
          placeholder={placeholder}
          sending={s.sending}
          files={s.files}
          adding={s.adding}
          onFiles={add}
          onRemoveFile={(id) => draft.remove(id)}
          plain={plain}
          mode={mode}
          modes={program.modes}
          onMode={(m) => draft.change({ mode: m })}
          agents={all}
          agent={agent}
          onAgent={(name) => draft.change({ agent: name === AGENT_OF[mode] ? null : name })}
          canSend={can}
          onSend={go}
          extra={
            <>
              <DraftTicket client={client} draft={draft} />
              <SlackOffers client={client} text={s.text} files={s.files} disabled={s.sending} onAdd={(files) => draft.take(files)} />
            </>
          }
          adds={<AddContext client={client} disabled={s.sending} onAdd={(files) => draft.take(files)} />}
          label="Start"
          findFiles={plain ? undefined : findFiles}
          saved={settings?.savedMessages}
          skills={skills}
          model={<ModelPicker client={client} account={account} onAccount={(to) => (rememberAccount(its, to), pickedAgain((n) => n + 1))} providers={providers} model={s.model ?? usual} effort={s.model === null ? null : s.effort} only={onlyClaude(null, mode)} disabled={s.sending || !connected} onPick={(model, effort, mode) => draft.change({ ...(mode ? { mode } : {}), ...(model === usual && effort === null ? { model: null, effort: null } : { model, effort })})} />}
        />
      <ErrorText>{s.error ?? agents.error}</ErrorText>
      {!connected && <NotYet draft={draft} />}
      <div className="-mt-1 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm text-quiet">
        <p className="min-w-0 flex-[1_1_320px]">{plain && !looksOnly(mode) ? `${who} answers and looks things up. When code has to change, it asks you to connect the repo.` : MODES.find((m) => m.id === mode)!.about}</p>
        <FreeMark client={client} />
        {mode === "auto" && !plain && (
          <span className="flex items-center gap-2">
            Stop for me
            <Select aria-label="Stop for me" value={s.stop} options={STOP_CHOICES} disabled={s.sending} onPick={(stop) => draft.change({ stop })} />
          </span>
        )}
        {mode === "auto" && !plain && <p className="basis-full">{"here" in s.from ? "In your own folder nothing is sent to GitHub: it stops when the work is tested. Pick a new branch below to go up to the pull request." : "It sends its own branch to GitHub and opens the pull request for you. It never merges, that is your click."}</p>}
      </div>
    </Who>
  );
}

/** The middle of the page, for a chat that is about to begin. */
export function StartPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="glow flex flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-4 pt-[clamp(24px,9vh,96px)] pb-10 sm:px-5">
        <h1 className="text-xl font-medium [overflow-wrap:anywhere]">{title}</h1>
        {children}
      </div>
    </div>
  );
}
