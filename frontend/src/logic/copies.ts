import type { CopyLeftover, CopyRow, CopyStay } from "../../../shared/protocol.ts";

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "a, b and 3 more" */
export function namesText({ files, count }: { files: string[]; count: number }): string {
  const rest = count - files.length;
  if (rest > 0) return `${files.join(", ")} and ${rest} more`;
  return files.length < 2 ? files.join("") : `${files.slice(0, -1).join(", ")} and ${files.at(-1)}`;
}

/** What is only in the folder of a chat, so the folder stays. Null = nothing. */
export function leftText({ files, commits, own }: Pick<CopyLeftover, "files" | "commits" | "own">): string | null {
  const parts = [files > 0 && many(files, "changed file"), commits > 0 && many(commits, "commit"), own.count > 0 && namesText(own)].filter((x) => x !== false);
  return parts.length === 0 ? null : parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

/** Why it stays when the app tidies up by itself. */
export function stayText(s: CopyStay): string {
  switch (s.what) {
    case "changes":
      return `${many(s.count, "changed file")} not committed`;
    case "commits":
      return `${many(s.count, "commit")} only on this computer`;
    case "loose":
      return `${many(s.count, "commit")} on no branch`;
    case "own":
      return `Only here: ${namesText(s)}`;
    case "halfway":
      return "A merge or rebase is not finished, or no branch is open";
    case "unknown":
      return "Git can’t read all that is in it";
    case "working":
      return "An agent is at work";
    case "question":
      return "Something waits for your answer";
    case "plan":
      return "A plan waits for your answer";
    case "auto":
      return "Work goes on by itself";
    case "preview":
      return "Its page is running";
    case "terminal":
      return "A terminal is open";
  }
}

/** Goes with "Remove all that are safe": nothing gets lost and nobody needs it now. */
export const isSafe = (c: CopyRow): boolean => c.stays.length === 0;

/** What removing it by hand means, before it is done. Null = it needs no question. */
export function removalText(c: CopyRow): { lost: string | null; rest: string } | null {
  if (isSafe(c) || c.stays.every((s) => s.what === "commits")) return null;
  const lost = c.stays.flatMap((s) => {
    if (s.what === "changes") return [`changes in ${many(s.count, "file")} that are not committed (${namesText(s)})`];
    if (s.what === "loose") return [`${many(s.count, "commit")} that ${s.count === 1 ? "is" : "are"} on no branch`];
    if (s.what === "own") return [`${namesText(s)}, which ${s.count === 1 ? "is" : "are"} only in this copy and in no commit`];
    if (s.what === "halfway") return ["a merge or rebase that is not finished"];
    return s.what === "unknown" ? ["whatever else is in it: Git can’t read all of it"] : [];
  });
  const ends = [c.stays.some((s) => s.what === "preview") ? "its page" : null, c.stays.some((s) => s.what === "terminal") ? "its terminals" : null].filter((x) => x !== null);
  const commits = c.stays.find((s) => s.what === "commits");
  return {
    lost: lost.length === 0 ? null : `This deletes for good: ${lost.join("; ")}.`,
    rest: [ends.length === 0 ? "" : `It closes ${ends.join(" and ")}.`, commits ? `The ${many(commits.count, "commit")} that ${commits.count === 1 ? "is" : "are"} only on this computer ${commits.count === 1 ? "stays" : "stay"} in the branch.` : "", c.chats.length === 0 ? "The branch stays." : `The branch and ${c.chats.length === 1 ? "its chat stay" : "its chats stay"}; the copy is made again when you write there.`].filter(Boolean).join(" "),
  };
}

/** By repo, in the order of their names; what takes the most room comes first. */
export function byRepo(copies: readonly CopyRow[]): { id: string; repo: string; copies: CopyRow[] }[] {
  const out = new Map<string, { id: string; repo: string; copies: CopyRow[] }>();
  for (const c of copies) {
    const at = out.get(c.projectId) ?? { id: c.projectId, repo: c.repo, copies: [] };
    at.copies.push(c);
    out.set(c.projectId, at);
  }
  for (const r of out.values()) r.copies.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || (a.branch ?? "").localeCompare(b.branch ?? ""));
  return [...out.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

/** Null = nothing is measured yet. */
export function totalOf(copies: readonly CopyRow[]): number | null {
  const known = copies.flatMap((c) => (c.bytes === null ? [] : [c.bytes]));
  return known.length === 0 && copies.length > 0 ? null : known.reduce((a, b) => a + b, 0);
}
