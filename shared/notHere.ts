import type { RepoName } from "./work.ts";

const START = "github:";

/**
 * What to send as `projectId` for a repo that is on GitHub and not on this computer yet. Works in `rules.count`,
 * `rules.list`, `given.preview`, `agents.list` and `skills.list`: they answer with what is known by its name.
 */
export const notHere = ({ host, owner, name }: RepoName): string => `${START}${host}/${owner}/${name}`;

export function readNotHere(projectId: string | null): RepoName | null {
  const [host, owner, name, more] = projectId?.startsWith(START) ? projectId.slice(START.length).split("/") : [];
  return host && owner && name && more === undefined ? { host, owner, name } : null;
}
