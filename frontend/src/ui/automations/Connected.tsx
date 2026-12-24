import { useState } from "react";
import type { Automation, Connected as All, RepoName } from "../../../../shared/protocol.ts";
import { inRepo, needCount, repoLabel, repoValue } from "../../logic/automations.ts";
import { toReview } from "../../logic/reviews.ts";
import { HREF, watchedHref } from "../../logic/route.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton, Link, Switch, TextField } from "../bits.tsx";
import { goTo, useAction, useNow, useOnce } from "../hooks.ts";
import { JiraPart } from "./JiraPart.tsx";
import { Group, Leaf, More, Note, NoteLink, Tree, useTree } from "./tree.tsx";

/** Everything the user is part of, as a tree. */
export function Connected({ client, all, mention, onEditMention, repo, picked, connected }: { client: WsClient; all: All; mention: Automation; onEditMention: () => void; repo: RepoName | null; picked: string | null; connected: boolean }) {
  const now = useNow();
  const look = useAction({ again: true });
  const turn = useAction({ again: true });
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-2.5 border-y border-line px-2.5 py-2.5">
        <button type="button" onClick={onEditMention} className="min-w-0 flex-1 text-left text-sm text-quiet hover:text-ink">
          <span className="block font-medium text-ink">{mention.title}</span>
          You read it before it is sent. <span className="underline underline-offset-2">Change how</span>
        </button>
        <Switch on={mention.on} label={mention.title} disabled={turn.phase !== "ready" || !connected} onChange={(on) => void turn.run(() => client.request("automations.turn", { id: mention.id, on }))} />
      </div>
      <ErrorText>{turn.error}</ErrorText>
      <Tree picked={picked}>
        <JiraPart client={client} jira={all.jira} />
        <GitHubPart client={client} all={all} repo={repo} connected={connected} />
      </Tree>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 text-sm text-quiet">
        <Link href={settingsHref("apps")} className="underline underline-offset-2 hover:text-ink">
          Connect more tools
        </Link>
        <span className="ml-auto inline-flex items-center gap-1">
          {all.reading || look.phase !== "ready" ? "Looking…" : all.readAt ? `Looked ${age(all.readAt, now)}` : "Not looked yet"}
          <IconButton icon="refresh" label="Look now" disabled={all.reading || look.phase !== "ready" || !connected} onClick={() => void look.run(() => client.request("automations.refresh", {}))} />
        </span>
      </div>
      <ErrorText>{look.error}</ErrorText>
    </div>
  );
}

/** GitHub: what waits for the user's review, then every account, its repos and their pull requests. */
function GitHubPart({ client, all, repo, connected }: { client: WsClient; all: All; repo: RepoName | null; connected: boolean }) {
  const { open, turn } = useTree();
  const names = all.github.flatMap((a) => a.repos.map((r) => r.repo));
  const pulls = all.github.flatMap((a) => a.repos.flatMap((r) => r.pulls)).filter((r) => inRepo(repo, r.repo));
  const opened = all.opened.filter((r) => inRepo(repo, r.repo));
  const review = toReview(pulls, opened);
  return (
    <Group id="github" level={0} name="GitHub" needs={needCount([...pulls, ...opened])} about={all.github.length === 0 ? "Not connected" : all.github.length === 1 ? "1 account" : `${all.github.length} accounts`} strong>
      {all.github.length === 0 && (
        <Note level={0}>
          See your pull requests here. <NoteLink href={HREF.setup}>Sign in to GitHub</NoteLink>
        </Note>
      )}
      {review.length > 0 && (
        <Group id="review" level={1} name="Waiting for your review" about={String(review.length)}>
          {review.map((r) => (
            <Leaf key={r.key} r={r} level={1} place />
          ))}
        </Group>
      )}
      {opened.length > 0 && (
        <Group id="opened" level={1} name="You opened these" about={String(opened.length)}>
          {opened.map((r) => (
            <Leaf key={r.key} r={r} level={1} place />
          ))}
        </Group>
      )}
      {all.github.length > 0 && <Paste client={client} connected={connected} />}
      {all.github.map((a) => {
        const mine = a.repos.filter((r) => inRepo(repo, r.repo));
        const [busy, still] = [mine.filter((r) => r.open > 0), mine.filter((r) => r.open === 0)];
        const id = `${a.host}/${a.login}`;
        const row = (r: (typeof mine)[number]) => (
          <Group key={repoValue(r.repo)} id={`${id}/${repoValue(r.repo)}`} level={2} name={repoLabel(r.repo, names)} needs={needCount(r.pulls)} about={r.open === 0 ? "Nothing open" : `${r.open} open`}>
            {r.open === 0 && <Note level={2}>No pull request of yours is open here.</Note>}
            {r.pulls.map((p) => (
              <Leaf key={p.key} r={p} level={2} />
            ))}
          </Group>
        );
        const quiet = still.length <= 3 || open(`${id}:still`, false);
        return (
          <Group key={id} id={id} level={1} name={a.login} needs={needCount(mine.flatMap((r) => r.pulls))} about={a.host === "github.com" ? "" : a.host}>
            {a.problem && (
              <Note level={1}>
                {a.problem} {a.problem.includes("Settings") && <NoteLink href={settingsHref("github")}>Open Settings</NoteLink>}
              </Note>
            )}
            {busy.map(row)}
            {quiet && still.map(row)}
            {still.length > 3 && (
              <More level={2} onClick={() => turn(`${id}:still`, false)}>
                {quiet ? "Hide repos with nothing open" : `${still.length} repos with nothing open`}
              </More>
            )}
            {mine.length === 0 && !a.problem && <Note level={1}>{repo ? "Nothing of yours is open in this repo." : "Nothing of yours is open."}</Note>}
          </Group>
        );
      })}
    </Group>
  );
}

/** Any pull request by its link: it is read and explained. */
function Paste({ client, connected }: { client: WsClient; connected: boolean }) {
  const [link, setLink] = useState("");
  const read = useOnce();
  return (
    <li className="py-1 pr-2.5 pl-[44px]">
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim() === "") return;
          read.run(async (commandId) => {
            const { key } = await client.request("reviews.start", { pull: link, commandId });
            setLink("");
            goTo(watchedHref(key));
          });
        }}
      >
        <div className="flex gap-1.5">
          <TextField
            aria-label="Paste a link to a pull request"
            placeholder="Paste a link to a pull request"
            value={link}
            onChange={(e) => {
              read.fresh();
              setLink(e.target.value);
            }}
            className="w-full text-sm!"
          />
          {link.trim() !== "" && (
            <Button type="submit" disabled={read.busy || !connected}>
              {read.busy ? "Opening…" : "Review it"}
            </Button>
          )}
        </div>
        <ErrorText>{read.error}</ErrorText>
      </form>
    </li>
  );
}
