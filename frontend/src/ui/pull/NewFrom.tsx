import { useState } from "react";
import type { NewFrom as From } from "../../../../shared/team.ts";
import { many } from "../../logic/pull.ts";
import { visible } from "../../logic/tools.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import { Select } from "../Select.tsx";
import { GoAlong } from "./GoAlong.tsx";
import type { Part } from "./PullParts.tsx";
import { WriteWords } from "./WriteWords.tsx";

/** A new pull request from any branch of the repo. */
export function NewFrom({ branch, pick, open, ...part }: Part & { branch: string | null; pick: (branch: string) => void; open: (number: number) => void }) {
  const { client, threadId, repo } = part;
  const list = useAnswer(client, "pull.list", { threadId, repo }, []).data;
  const branches = useAnswer(client, "pull.branches", { threadId, repo, find: "", most: 1_000 }, []).data?.branches ?? list?.branches ?? [];
  const [base, setBase] = useState<string | null>(null);
  const { data, error, refresh } = useAnswer(client, "pull.from", branch === null ? null : { threadId, repo, branch, base }, ["pulls", "files"]);
  const now = data?.branch === branch ? data : null;
  const names = [...new Set([...(branch === null ? [] : [branch]), ...branches.map((b) => b.name)])];
  return (
    <section aria-label="New pull request" className="flex flex-col gap-4 px-5 py-5">
      <h2 className="text-base font-medium">New pull request</h2>
      <div className="flex flex-wrap gap-x-4 gap-y-3 text-sm text-quiet">
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
          From
          <Select aria-label="From which branch" className="max-w-full" value={branch ?? ""} options={names.map((n) => ({ value: n, label: n }))} onPick={(b) => (setBase(null), pick(b))} />
        </div>
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
          Into
          <Select aria-label="Into which branch" className="max-w-full" value={base ?? now?.base ?? list?.main ?? ""} options={(now?.bases ?? (list ? [list.main] : [])).map((n) => ({ value: n, label: n }))} onPick={setBase} disabled={!now} />
        </div>
      </div>
      {branch === null ? (
        <p className="text-sm text-quiet">{list && names.length === 0 ? "No branch has work that is in no pull request yet." : "Pick the branch with your work."}</p>
      ) : !now ? (
        error ? (
          <div className="flex flex-col items-start gap-2">
            <ErrorText>{error}</ErrorText>
            <Button onClick={refresh}>Try again</Button>
          </div>
        ) : (
          <p className="text-quiet">Looking what is in it…</p>
        )
      ) : (
        <Form key={branch} {...part} now={now} reload={refresh} open={open} />
      )}
    </section>
  );
}

function Form({ client, threadId, repo, connected, now, reload, open }: Part & { now: From; reload: () => void; open: (number: number) => void }) {
  const { branch, base, commits, more, toPush, onlyHere } = now;
  const kept = `pull:${threadId}:${repo}:${branch}`;
  const [title, setTitle, forgetTitle] = useKept(`${kept}:title`, now.title);
  const [text, setText, forgetText] = useKept(`${kept}:text`, now.text);
  const [draft, setDraft] = useState(false);
  const [own, setOwn] = useState<string[] | null>(null);
  const make = useOnce();
  if (now.existing) {
    const { number, title } = now.existing;
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="[overflow-wrap:anywhere]">
          This branch has pull request {number} already: {visible(title)}. New commits on the branch go into it.
        </p>
        <Button onClick={() => open(number)}>Open it</Button>
      </div>
    );
  }
  if (now.not !== null) return <p className="[overflow-wrap:anywhere]">{now.not}</p>;
  const all = commits.length + more;
  const send = (sure: boolean) => {
    setOwn(null);
    make.run(async (commandId) => {
      try {
        const r = await client.request("pull.openFrom", { threadId, repo, branch, base, head: now.head, title, text, draft, commandId, sure });
        if ("own" in r) return setOwn(r.own);
        forgetTitle();
        forgetText();
        open(r.number);
      } catch (err) {
        reload();
        throw err;
      }
    });
  };
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      make.fresh();
    };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!make.busy && connected) send(false);
      }}
    >
      <div className="flex flex-col gap-1">
        <p>
          {many(all, "commit")}
          {toPush > 0 && <span className="text-quiet">{toPush === all ? (all === 1 ? ", only on this computer" : ", all only on this computer") : `, ${toPush} of them only on this computer`}</span>}
        </p>
        <ul className="rows max-h-[30vh] overflow-y-auto! text-sm">
          {commits.map((c) => (
            <li key={c.sha} className="py-1.5 [overflow-wrap:anywhere]">
              {visible(c.subject)}
            </li>
          ))}
          {more > 0 && <li className="py-1.5 text-quiet">and {more} more</li>}
        </ul>
        {toPush > 0 && <p className="text-sm text-quiet">{onlyHere ? "The branch is not on GitHub yet. It is pushed when you create the pull request, not before." : `${toPush === 1 ? "That one is" : "Those are"} pushed when you create the pull request, not before.`}</p>}
        {now.unsaved > 0 && <p className="text-sm text-quiet">{many(now.unsaved, "changed file")} {now.unsaved === 1 ? "is" : "are"} in no commit, so {now.unsaved === 1 ? "it stays" : "they stay"} on this computer.</p>}
        {now.conflict && <p className="text-sm text-ask">{base} changed the same lines meanwhile. It can be opened, but not merged before that is solved.</p>}
      </div>
      <label className="flex flex-col gap-1.5 text-sm text-quiet">
        Title
        <TextField value={title} maxLength={250} onChange={(e) => change(setTitle)(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5 text-sm text-quiet">
        What changed and why
        <textarea value={text} rows={5} onChange={(e) => change(setText)(e.target.value)} className="field field-sizing-content max-h-[50vh] min-h-[110px] resize-none" />
      </label>
      <WriteWords client={client} threadId={threadId} repo={repo} branch={branch} base={base} connected={connected} now={{ title, text }} take={(w) => (change(setTitle)(w.title), setText(w.text))} />
      <label className="flex min-h-8 items-center gap-2.5 text-sm">
        <input type="checkbox" checked={draft} onChange={(e) => change(setDraft)(e.target.checked)} />
        As a draft: nobody is asked to look at it yet
      </label>
      <ErrorText>{make.error}</ErrorText>
      <div>
        <Button look="main" type="submit" disabled={make.busy || !connected || title.trim() === ""}>
          {make.busy ? "Creating…" : toPush > 0 ? "Push and create pull request" : "Create pull request"}
        </Button>
      </div>
      {own && <GoAlong own={own} repo={repo} base={base} send={() => send(true)} onClose={() => setOwn(null)} />}
    </form>
  );
}
