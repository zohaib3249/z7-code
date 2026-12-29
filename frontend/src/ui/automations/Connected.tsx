import { useState } from "react";
import type { Connected as All, RepoName, WatchedRow } from "../../../../shared/protocol.ts";
import { inRepo, needCount, repoLabel, repoValue } from "../../logic/automations.ts";
import { toReview } from "../../logic/reviews.ts";
import { HREF, watchedHref } from "../../logic/route.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import { age } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton, Link, TextField } from "../bits.tsx";
import { goTo, useAction, useNow, useOnce } from "../hooks.ts";
import { JiraPart } from "./JiraPart.tsx";
import { Group, Leaf, Note, NoteLink, Tree } from "./tree.tsx";

/** The pull requests or the tickets the user is part of, as a tree. */
export function Connected({ client, all, part, repo, picked, connected }: { client: WsClient; all: All; part: "pulls" | "tickets"; repo: RepoName | null; picked: string | null; connected: boolean }) {
  const now = useNow();
  const look = useAction({ again: true });
  return (
    <div className="flex flex-col gap-2.5">
      <Tree picked={picked}>
        {part === "tickets" ? <JiraPart client={client} jira={all.jira} /> : <GitHubPart client={client} all={all} repo={repo} connected={connected} />}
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

/** What waits for the user's review, then the open ones of each repo. Each stands once. */
function GitHubPart({ client, all, repo, connected }: { client: WsClient; all: All; repo: RepoName | null; connected: boolean }) {
  const pulls = all.github.flatMap((a) => a.repos.flatMap((r) => r.pulls)).filter((r) => inRepo(repo, r.repo));
  const opened = all.opened.filter((r) => inRepo(repo, r.repo));
  const review = toReview(pulls, opened);
  const above = new Set([...review, ...opened].map((r) => r.key));
  const repos = new Map<string, { repo: RepoName; rows: WatchedRow[] }>();
  for (const a of all.github) for (const r of a.repos) if (inRepo(repo, r.repo)) {
    const at = repos.get(repoValue(r.repo)) ?? { repo: r.repo, rows: [] };
    at.rows.push(...r.pulls.filter((p) => !above.has(p.key)));
    repos.set(repoValue(r.repo), at);
  }
  const busy = [...repos.values()].filter((r) => r.rows.length > 0);
  const names = busy.map((r) => r.repo);
  if (all.github.length === 0) {
    return (
      <Note level={0}>
        See your pull requests here. <NoteLink href={HREF.setup}>Sign in to GitHub</NoteLink>
      </Note>
    );
  }
  return (
    <>
      <Paste client={client} connected={connected} />
      {all.github.map((a) =>
        a.problem ? (
          <Note key={`${a.host}/${a.login}`} level={0}>
            {a.login}: {a.problem} {a.problem.includes("Settings") && <NoteLink href={settingsHref("github")}>Open Settings</NoteLink>}
          </Note>
        ) : null,
      )}
      {review.length > 0 && (
        <Group id="review" level={0} name="Waiting for your review" about={String(review.length)} strong>
          {review.map((r) => (
            <Leaf key={r.key} r={r} level={0} place />
          ))}
        </Group>
      )}
      {opened.some((r) => !review.includes(r)) && (
        <Group id="opened" level={0} name="You opened these" about={String(opened.length)} strong>
          {opened.filter((r) => !review.includes(r)).map((r) => (
            <Leaf key={r.key} r={r} level={0} place />
          ))}
        </Group>
      )}
      {busy.map((r) => (
        <Group key={repoValue(r.repo)} id={`repo/${repoValue(r.repo)}`} level={0} name={repoLabel(r.repo, names)} needs={needCount(r.rows)} about={`${r.rows.length} open`} strong>
          {r.rows.map((p) => (
            <Leaf key={p.key} r={p} level={0} />
          ))}
        </Group>
      ))}
      {busy.length === 0 && review.length === 0 && opened.length === 0 && <Note level={0}>{repo ? "Nothing of yours is open in this repo." : "Nothing of yours is open."}</Note>}
    </>
  );
}

/** Any pull request by its link: it is read and explained. */
function Paste({ client, connected }: { client: WsClient; connected: boolean }) {
  const [link, setLink] = useState("");
  const read = useOnce();
  return (
    <li className="px-2.5 pb-2">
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
