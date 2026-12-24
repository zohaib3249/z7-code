import { AppError } from "../lib/errors.ts";
import type { ExecResult } from "../lib/exec.ts";

/** `limit` = GitHub wants a pause; `gone` = not there, or this account may not see it. */
export type GitHubProblem = "network" | "signed-out" | "gone" | "limit" | "refused" | "other";

/** `message` is for the user. */
export class GitHubError extends AppError {
  readonly kind: GitHubProblem;
  /** What GitHub said, for telling refusals apart. Never shown as it is. */
  readonly said: string;

  constructor(kind: GitHubProblem, message: string, said = "") {
    super(kind === "gone" ? "not_found" : kind === "refused" ? "conflict" : "internal", message);
    this.kind = kind;
    this.said = said;
  }
}

const NETWORK = /error connecting|dial tcp|lookup |no such host|timeout|timed out|connection (refused|reset)|network is unreachable|TLS handshake|EOF|HTTP 5\d\d/i;

export function problemOf(r: ExecResult, login: string): GitHubError {
  const said = `${r.stderr}\n${r.stdout.slice(0, 4000)}`;
  if (r.missing) return new GitHubError("other", "GitHub's own program (gh) is not on this computer. Install it from cli.github.com.");
  if (/rate limit|HTTP 429|abuse detection/i.test(said)) return new GitHubError("limit", "GitHub wants a pause because of too many questions. It works again within the hour.", said);
  if (/HTTP 401|Bad credentials/i.test(said)) return signedOut(login);
  if (/HTTP 40[49]|HTTP 410|Could not resolve to a/i.test(said) && !/HTTP 409/.test(said)) return new GitHubError("gone", `GitHub does not show this to ${login}. It was removed, or the account has no access.`, said);
  if (/HTTP 4\d\d/.test(said)) return new GitHubError("refused", `GitHub did not allow this for ${login}.`, said);
  if (r.timedOut || r.code === null || NETWORK.test(said)) return new GitHubError("network", "GitHub can't be reached right now. Check your internet and try again.", said);
  return new GitHubError("other", "GitHub gave an answer that can't be used. Try again in a minute.", said);
}

export const signedOut = (login: string) => new GitHubError("signed-out", `The sign-in of ${login} ended. Sign in again under Settings.`);
