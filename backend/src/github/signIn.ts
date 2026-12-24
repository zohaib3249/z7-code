import type { SignInState } from "../../../shared/work.ts";
import type { Changes } from "../lib/changes.ts";
import type { GitHub } from "./github.ts";

/** GitHub's code is good for 15 minutes; then gh gives up by itself. */
const LIMIT_MS = 16 * 60_000;
const CODE = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/;

/** One sign-in in the browser at a time, for every tab the same. gh keeps the token; it is never seen here. */
export class SignIn {
  private readonly github: GitHub;
  private readonly changes: Changes;
  private current: { host: string; code: string | null; stop: AbortController; done: Promise<void> } | null = null;
  private last: SignInState = { state: "none" };

  constructor(github: GitHub, changes: Changes) {
    this.github = github;
    this.changes = changes;
  }

  get state(): SignInState {
    if (!this.current) return this.last;
    return { state: "waiting", code: this.current.code, url: `https://${this.current.host}/login/device` };
  }

  start(host: string): SignInState {
    if (!this.current) {
      const run = { host, code: null as string | null, stop: new AbortController(), done: Promise.resolve() };
      this.current = run;
      run.done = this.run(run).catch((err: unknown) => {
        console.error("the sign-in with GitHub broke off", err);
        this.end(run, { state: "failed", message: "The sign-in did not work. Try again." });
      });
      this.changes.tell("setup");
    }
    return this.state;
  }

  cancel(): SignInState {
    const run = this.current;
    if (run) {
      this.end(run, { state: "none" });
      run.stop.abort();
    } else this.last = { state: "none" };
    return this.state;
  }

  async stopped(): Promise<void> {
    await this.current?.done;
  }

  private async run(run: NonNullable<SignIn["current"]>): Promise<void> {
    const { host, stop } = run;
    const before = await this.accounts(host);
    let written = "";
    // Without a terminal gh asks nothing and opens nothing: it writes the code and waits for GitHub.
    // No protocol is named, so what the user set for git stays.
    const r = await this.github.gh(["auth", "login", "--hostname", host, "--web", "--skip-ssh-key"], {}, {
      timeoutMs: LIMIT_MS,
      signal: stop.signal,
      onStderr: (text) => {
        written = (written + text).slice(-4000);
        const code = CODE.exec(written)?.[1];
        if (!code || run.code) return;
        run.code = code;
        if (this.current === run) this.changes.tell("setup");
      },
    });
    if (this.current !== run) return; // called off
    if (r.missing) return this.end(run, { state: "failed", message: "GitHub's program is not on this computer. Install it first." });
    if (r.code !== 0) {
      const late = r.timedOut || /expired/i.test(r.stderr);
      const refused = /denied/i.test(r.stderr);
      return this.end(run, { state: "failed", message: late ? "The code was not used in time. Start again to get a new one." : refused ? "The sign-in was refused on GitHub. Start again if that was a mistake." : "GitHub could not be reached, or did not accept the sign-in. Check the internet connection and try again." });
    }
    const after = await this.accounts(host);
    // gh makes the new account the one the terminal uses. The user did not ask for that.
    const active = before.find((a) => a.active)?.login;
    const now = after.find((a) => a.active)?.login ?? null;
    if (active && now !== active) await this.github.gh(["auth", "switch", "--hostname", host, "--user", active]);
    await this.github.refresh();
    this.end(run, { state: "done", login: now });
  }

  private async accounts(host: string): Promise<{ login: string; active: boolean }[]> {
    const r = await this.github.gh(["auth", "status", "--json", "hosts"]);
    try {
      return (JSON.parse(r.stdout) as { hosts: Record<string, { login: string; active: boolean }[]> }).hosts[host] ?? [];
    } catch {
      return [];
    }
  }

  private end(run: NonNullable<SignIn["current"]>, state: SignInState): void {
    if (this.current !== run) return;
    this.current = null;
    this.last = state;
    this.changes.tell("setup");
  }
}
