import type { RepoName } from "../../../shared/work.ts";

const OTHERS = /^localhost$|gitlab|gitea|forgejo|gogs|gerrit|bitbucket|codeberg|azure|devops|sourcehut/;

/** Which repo on GitHub an address stands for; null when it is not one we can read (a folder, for example). */
export function parseRemote(url: string, knownHosts: readonly string[] = ["github.com"]): RepoName | null {
  const m = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|git:\/\/|(?:[^@/:]+@))([^/:]+)(?::\d+)?[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const [, rawHost, owner, name] = m as unknown as [string, string, string, string];
  const host = rawHost.toLowerCase();
  // With two accounts people give github.com a second name in their ssh settings, like "github-work" or just "work".
  // A name without a dot is no address on the internet. One that says it is another service is left alone.
  const nickname = !host.includes(".") && (/github/.test(host) || (!/^https?:|^git:/.test(url.trim()) && !OTHERS.test(host)));
  const real = knownHosts.includes(host) ? host : nickname ? "github.com" : host;
  return { host: real, owner, name };
}

/** GitHub does not care about upper and lower case in names. */
export const repoKey = ({ host, owner, name }: RepoName): string => `${host}/${owner}/${name}`.toLowerCase();
