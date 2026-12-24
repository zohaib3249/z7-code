import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Exact, TextField } from "../bits.tsx";
import { GoAlong } from "../pull/GoAlong.tsx";

export const SECRET = "This file may hold passwords or keys. Once it is committed and pushed, everyone who can see the repo can read them.";

/** Where the words of a commit are kept until it is made. */
export const messageKey = (threadId: string, repo: string) => `z7:commit:${threadId}${repo && `:${repo}`}`;

/** Writing a commit in one repo of a chat, making it and sending it, and what can be in the way. The page Code and the Changes tab share it. */
export function useCommit({ client, threadId, repo, work, say }: { client: WsClient; threadId: string; repo: string; /** One thing at a time; says what went wrong. */ work: (kind: "commit" | "push", what: () => Promise<void>) => Promise<void>; say: (words: string, bad?: boolean) => void }) {
  const key = messageKey(threadId, repo);
  const [kept, setKept] = useState(() => ({ key, text: localStorage.getItem(key) ?? "" }));
  if (kept.key !== key) setKept({ key, text: localStorage.getItem(key) ?? "" });
  const [refused, setRefused] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ kind: "who"; again: () => void } | { kind: "own"; own: string[] } | null>(null);
  const message = kept.text;
  useEffect(() => {
    if (kept.text === "") localStorage.removeItem(kept.key);
    else localStorage.setItem(kept.key, kept.text);
  }, [kept]);
  const setMessage = (text: string) => setKept({ key, text });
  /** `before` tells what to add to the good news; null = it can't go on. */
  const commit = (what: { all: boolean; head: string | null; seen?: string }, before?: () => Promise<string | null>): void =>
    void work("commit", async () => {
      setRefused(null);
      const more = before ? await before() : "";
      if (more === null) return;
      const r = await client.request("code.commit", { threadId, message, repo, ...what });
      if (r.state === "who") return setAsking({ kind: "who", again: () => commit(what, before) });
      if (r.state === "refused") return setRefused(r.words);
      setMessage("");
      say(`Committed.${more}${r.left > 0 ? ` ${r.left === 1 ? "A new file" : `${r.left} new files`} that may hold passwords ${r.left === 1 ? "was" : "were"} left out.` : ""}`);
    });
  const push = (sure = false): void =>
    void work("push", async () => {
      setAsking(null);
      const r = await client.request("pull.push", { threadId, repo, sure });
      if ("own" in r) return setAsking({ kind: "own", own: r.own });
      say("The commits are on GitHub.");
    });
  const dialogs = (
    <>
      {asking?.kind === "own" && <GoAlong own={asking.own} repo={repo} send={() => push(true)} onClose={() => setAsking(null)} />}
      {asking?.kind === "who" && <Who client={client} threadId={threadId} repo={repo} done={() => (setAsking(null), asking.again())} onClose={() => setAsking(null)} />}
      {refused !== null && <Refused words={refused} onClose={() => setRefused(null)} />}
    </>
  );
  return { message, setMessage, commit, push, dialogs };
}

/** What a check before the commit said. */
export const Refused = ({ words, onClose }: { words: string; onClose: () => void }) => (
  <Dialog title="Nothing was committed" onClose={onClose} className="w-[min(46rem,94vw)]!">
    <div className="flex min-h-0 flex-col gap-3 p-4">
      <p>A check that runs before every commit of this repo said no. Fix what it says, then commit again.</p>
      <Exact className="max-h-[50vh] overflow-y-auto">{words || "It gave no reason."}</Exact>
    </div>
  </Dialog>
);

export function Sure({ title, children, go, run, onClose }: { title: string; children: ReactNode; go: string; run: () => void; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <p>{children}</p>
        <div className="flex justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button look="main" onClick={run}>
            {go}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function Who({ client, threadId, repo, done, onClose }: { client: WsClient; threadId: string; repo: string; done: (who: { name: string; email: string }) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await client.request("code.who", { threadId, name, email, repo });
      done({ name, email });
    } catch (err) {
      setError(plainError(err));
    }
  };
  return (
    <Dialog title="Who are you?" onClose={onClose}>
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3 p-4">
        <p>Every commit says who made it, and git does not know your name yet. It is kept for this repo.</p>
        <TextField aria-label="Your name" placeholder="Your name" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        <TextField aria-label="Your email" placeholder="Your email, best the one you use on GitHub" value={email} onChange={(e) => setEmail(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" look="main" className="self-end" disabled={name.trim() === "" || email.trim() === ""}>
          Save and commit
        </Button>
      </form>
    </Dialog>
  );
}
