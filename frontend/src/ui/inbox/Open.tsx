import { useState } from "react";
import type { Connected as All, RepoName } from "../../../../shared/protocol.ts";
import { allRows, repoLabel, repoValue } from "../../logic/automations.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Connected } from "../automations/Connected.tsx";
import { Button, ErrorText } from "../bits.tsx";
import { Select } from "../Select.tsx";

/** All open pull requests or tickets, not only those with news. */
export function OpenList({ client, tree, part, picked, connected }: { client: WsClient; tree: { data: All | null; error: string | null; refresh: () => void }; part: "pulls" | "tickets"; picked: string | null; connected: boolean }) {
  const [repo, setRepo] = useState<RepoName | null>(null);
  if (!tree.data) {
    return tree.error ? (
      <div className="flex flex-col items-start gap-2 px-3 pt-3">
        <ErrorText>{tree.error}</ErrorText>
        <Button onClick={tree.refresh}>Try again</Button>
      </div>
    ) : (
      <p className="px-3 pt-3 text-quiet">Loading…</p>
    );
  }
  const known = new Map<string, RepoName>();
  for (const { repo: r } of allRows(tree.data)) if (r) known.set(repoValue(r).toLowerCase(), r);
  const repos = [...known.values()];
  return (
    <div className="flex flex-col gap-2 pt-2.5">
      {part === "pulls" && repos.length > 1 && <Select aria-label="Which repo" value={repoValue(repo)} onPick={(v) => setRepo(repos.find((r) => repoValue(r) === v) ?? null)} options={[{ value: "", label: "All repos" }, ...repos.map((r) => ({ value: repoValue(r), label: repoLabel(r, repos) }))]} className="mx-2.5 max-w-60 self-start text-sm" />}
      <Connected client={client} all={tree.data} part={part} repo={repo} picked={picked} connected={connected} />
    </div>
  );
}
