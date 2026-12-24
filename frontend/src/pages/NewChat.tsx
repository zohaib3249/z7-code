import { AGENT_OF } from "../../../shared/modes.ts";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Project } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Choice } from "../logic/pick.ts";
import { moveDraft, type ChatDraft } from "../logic/newChat.ts";
import { NO_REPO, OPEN_FOLDER } from "../logic/sidebar.ts";
import { chatHref, HREF, newChatHref } from "../logic/route.ts";
import type { WsClient } from "../rpc/socket.ts";
import { BranchPick, useBranches } from "../ui/BranchPick.tsx";
import { ClaudeSessions } from "../ui/ClaudeSessions.tsx";
import { Link } from "../ui/bits.tsx";
import { goTo, useAnswer, useQuery } from "../ui/hooks.ts";
import { RepoSettings } from "../ui/RepoSettings.tsx";
import { Select } from "../ui/Select.tsx";
import { GivenDialog } from "../ui/skills/GivenDialog.tsx";
import { StartCard, StartPage } from "../ui/StartCard.tsx";

/** Every place to pick from, see `startPlaces`. */
interface Elsewhere {
  repos: readonly Choice<string>[];
  draftOf: (about: string) => ChatDraft;
  /** The user picks a folder that is not in the list. What is written goes along. */
  onOpenRepo: () => void;
}

/** What is written goes along to the other one. */
function WhereChoice({ value, name, repos, draftOf, onOpenRepo }: Elsewhere & { value: string; name: string }) {
  const draft = draftOf(value);
  const { sending, adding } = useSyncExternalStore(draft.onChange, draft.getState);
  const options = [...(repos.some((r) => r.value === value) ? [] : [{ value, label: name }]), ...repos];
  const pick = (to: string) => {
    if (to === OPEN_FOLDER) return onOpenRepo();
    moveDraft(draft, draftOf(to));
    goTo(newChatHref(to));
  };
  return <Select aria-label="Where to chat" value={value} options={options} disabled={sending || adding.length > 0} onPick={pick} className="-mt-1 max-w-full self-start" />;
}

/** Only a chat: no repo, no branch, nothing to pick. */
export function PlainNewChat({ client, repos, draftOf, onOpenRepo }: Elsewhere & { client: WsClient }) {
  return (
    <StartPage title="What do you want to talk about?">
      <WhereChoice value={WITHOUT_REPO} name={NO_REPO} repos={repos} draftOf={draftOf} onOpenRepo={onOpenRepo} />
      <StartCard
        client={client}
        draft={draftOf(WITHOUT_REPO)}
        projectId={WITHOUT_REPO}
        placeholder="Ask anything"
        blocked={false}
        start={async (chat) => {
          const { threadId } = await client.request("chat.start", { ...chat, projectId: WITHOUT_REPO });
          goTo(chatHref(threadId));
        }}
      />
      <ClaudeSessions client={client} repoId={null} />
    </StartPage>
  );
}

export function NewChat({ client, repoId, project, name, draft, repos, draftOf, onOpenRepo }: Elsewhere & { client: WsClient; /** `notHere(…)` as long as the repo is only on GitHub. */ repoId: string; /** Undefined = it is not on this computer. */ project: Project | undefined; /** As the left bar calls it. */ name: string; draft: ChatDraft }) {
  const [given, setGiven] = useState(false);
  const { from, agent, mode } = useSyncExternalStore(draft.onChange, draft.getState);
  // "+" beside the chats of a branch leads here with the branch.
  const query = useQuery();
  const asked = new URLSearchParams(query).get("branch");
  // From a ticket: it is connected already.
  const ticket = new URLSearchParams(query).get("ticket");
  useEffect(() => {
    if (ticket === null) return;
    draft.change({ ticket });
    goTo(location.pathname, { replace: true });
  }, [ticket, draft]);
  const branches = useBranches(client, repoId);
  const { list, error, empty } = branches;
  useEffect(() => {
    if (asked === null || (list === null && error === null)) return;
    // The branch that is open in the user's folder can't be open twice, so the chat goes there.
    draft.change({ from: list?.own?.branch === asked ? { here: true } : { branch: asked } });
    goTo(location.pathname, { replace: true });
  }, [asked, draft, list, error]);
  const rules = useAnswer(client, "rules.count", { projectId: repoId }, ["rules", "settings"]).data?.count;
  const settings = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings;
  const startMode = settings?.startMode;
  return (
    <StartPage title={`What should we work on in ${name}?`}>
      <WhereChoice value={repoId} name={name} repos={repos} draftOf={draftOf} onOpenRepo={onOpenRepo} />
      <StartCard
        client={client}
        draft={draft}
        projectId={repoId}
        placeholder="Describe what you want"
        blocked={list === null || empty}
        start={async (chat) => {
          const { threadId } = await client.request("chat.start", { ...chat, projectId: repoId });
          goTo(chatHref(threadId));
        }}
      />
      {list?.plain ? (
        <p className="text-sm text-quiet">Agents work right in {list.own?.folder}. It has no git, so there are no branches, no list of changes, and nothing can be undone from here.</p>
      ) : (
        <BranchPick branches={branches} from={from} onFrom={(from) => draft.change({ from })} />
      )}
      <ClaudeSessions key={repoId} client={client} repoId={repoId} />
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-quiet">
        {list && !list.plain && <span>{list.account ? `Pushes as ${list.account}` : list.onGitHub ? <Link href={HREF.setup} className="underline">Sign in to GitHub to push</Link> : "Not on GitHub. The work stays on this computer"}</span>}
        {rules !== undefined && (
          <button type="button" className="underline hover:text-ink" onClick={() => setGiven(true)}>
            {rules === 0 ? "No rules yet" : rules === 1 ? "1 rule applies" : `${rules} rules apply`}
          </button>
        )}
      </div>
      {settings?.teamRepo === null && (
        <p className="text-sm text-ask">
          Claude does not know your team’s rules and skills yet.{" "}
          <Link href={`${HREF.settings}/team-rules`} className="underline">
            Say where they are
          </Link>
        </p>
      )}
      {list?.problem && <p className="text-sm text-ask">{list.problem}</p>}
      {!project && <p className="text-sm text-quiet">This repo is on GitHub and not on this computer yet. It is cloned into your working folder when you start.</p>}
      {list?.unsaved && !("here" in from) && <p className="text-sm text-quiet">Your own folder has changes that are not committed. They stay there and are not part of the new chat.</p>}
      <RepoSettings client={client} project={project} />
      {given && <GivenDialog client={client} of={{ projectId: repoId, agent: agent ?? AGENT_OF[mode ?? startMode ?? "auto"] }} onClose={() => setGiven(false)} />}
    </StartPage>
  );
}
