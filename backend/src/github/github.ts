import { findGh } from "./setupTools.ts";
import type { DatabaseSync } from "node:sqlite";
import type { GitHubAccount, GitHubRepo } from "../../../shared/work.ts";
import type { Changes } from "../lib/changes.ts";
import { exec, type ExecOptions, type ExecResult } from "../lib/exec.ts";
import type { SettingsStore } from "../settings/store.ts";
import { SignIn } from "./signIn.ts";

const TOKEN_MS = 2 * 60_000;

export interface GitHubDeps {
  db: DatabaseSync;
  changes: Changes;
  settings: SettingsStore;
  /** GitHub's own program. */
  command: string;
  env?: NodeJS.ProcessEnv;
}

type State = GitHubAccount["state"];
interface Account {
  host: string;
  login: string;
  state: State;
}

const EVERY = { "5min": 5 * 60_000, hour: 60 * 60_000, manual: null };
/** Everything the account can work on, not only what it owns. One line of JSON per repo. */
const REPOS_PATH = "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member";
const REPO_LINE = ".[] | [.owner.login, .name, .private, .archived, .fork, .default_branch, .pushed_at, .permissions.push] | @json";
/** What gh writes when GitHub was not reached, as opposed to a refusal. */
const NO_NETWORK = /error connecting|dial tcp|lookup |no such host|timeout|timed out|connection (refused|reset)|network is unreachable|TLS handshake|EOF|HTTP 5\d\d/i;

/**
 * The accounts signed in with `gh` and their repos, as last seen. The list stays when GitHub can't be reached.
 * Tokens stay in gh: one is read for a single call and handed on in that process's environment, never stored,
 * logged or put on a command line.
 */
export class GitHub {
  private readonly deps: GitHubDeps;
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopSettings: (() => void) | undefined;
  private readonly closing = new AbortController();
  ghMissing = false;
  /** Without a connection the list stays as it is, and is asked for when it is back. */
  offline: () => boolean = () => false;
  readonly signIn: SignIn;

  constructor(deps: GitHubDeps) {
    this.deps = deps;
    this.signIn = new SignIn(this, deps.changes);
  }

  /** Ask now, and from then on as often as the settings say. */
  start(): void {
    let last = this.deps.settings.get();
    this.stopSettings = this.deps.changes.listen((what) => {
      if (what !== "settings") return;
      const next = this.deps.settings.get();
      const showsMore = last.hiddenAccounts.some((a) => !next.hiddenAccounts.includes(a));
      const other = next.repoRefresh !== last.repoRefresh;
      last = next;
      if (showsMore) void this.refresh();
      else if (other) this.plan();
    });
    void this.refresh();
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    this.stopSettings?.();
    this.closing.abort();
    await this.signIn.stopped();
    await this.running;
  }

  get refreshing(): boolean {
    return this.running !== null;
  }

  accounts(): GitHubAccount[] {
    const hidden = this.deps.settings.get().hiddenAccounts;
    return (
      this.deps.db
        .prepare("SELECT a.host, a.login, a.state, (SELECT COUNT(*) FROM github_repos r WHERE r.host = a.host AND r.login = a.login) AS repos FROM github_accounts a ORDER BY a.host, a.login COLLATE NOCASE")
        .all() as { host: string; login: string; state: State; repos: number }[]
    ).map((a) => ({ ...a, hidden: hidden.includes(a.login) }));
  }

  /** Repos of the accounts that are shown (or of all), last changed first, each once. */
  repos({ hidden = false } = {}): GitHubRepo[] {
    const shown = new Set(this.accounts().filter((a) => hidden || !a.hidden).map((a) => `${a.host}/${a.login}`));
    const out = new Map<string, GitHubRepo>();
    for (const r of this.deps.db.prepare("SELECT * FROM github_repos ORDER BY pushed_at IS NULL, pushed_at DESC, owner, name, login").all() as Record<string, string | number | null>[]) {
      if (!shown.has(`${r.host}/${r.login}`)) continue;
      const key = `${r.host}/${r.owner}/${r.name}`.toLowerCase();
      const seen = out.get(key);
      if (seen) {
        seen.accounts.push(String(r.login));
        if (r.push !== null) seen.push = seen.push === true || r.push === 1;
      }
      else {
        out.set(key, { host: String(r.host), owner: String(r.owner), name: String(r.name), accounts: [String(r.login)], private: r.private === 1, archived: r.archived === 1, fork: r.fork === 1, push: r.push === null ? null : r.push === 1, pushedAt: r.pushed_at === null ? null : String(r.pushed_at) });
      }
    }
    return [...out.values()];
  }

  checkedAt(): string | null {
    return (this.deps.db.prepare("SELECT MAX(checked_at) AS at FROM github_accounts").get() as { at: string | null }).at;
  }

  /** Never rejects. A second call while one is running waits for that one. */
  refresh(): Promise<void> {
    this.running ??= (this.offline() ? Promise.resolve() : this.ask())
      .catch((err: unknown) => console.error("could not get the repo list from GitHub", err))
      .finally(() => {
        this.running = null;
        this.plan();
        this.deps.changes.tell("repos");
      });
    this.deps.changes.tell("repos");
    return this.running;
  }

  private plan(): void {
    clearTimeout(this.timer);
    const wait = EVERY[this.deps.settings.get().repoRefresh];
    if (wait === null || this.closing.signal.aborted) return;
    this.timer = setTimeout(() => void this.refresh(), wait);
    this.timer.unref();
  }

  private async ask(): Promise<void> {
    const found = await this.signedIn();
    if (!found || this.closing.signal.aborted) return;
    const { db } = this.deps;
    this.write(() => {
      const names = new Set(found.map((a) => `${a.host}/${a.login}`));
      for (const a of this.accounts()) {
        if (names.has(`${a.host}/${a.login}`)) continue; // signed out in gh by the user: gone from here too
        db.prepare("DELETE FROM github_repos WHERE host = ? AND login = ?").run(a.host, a.login);
        db.prepare("DELETE FROM github_accounts WHERE host = ? AND login = ?").run(a.host, a.login);
      }
      for (const a of found) this.setState(a);
    });
    const hidden = this.deps.settings.get().hiddenAccounts;
    await Promise.all(found.filter((a) => a.state === "ok" && !hidden.includes(a.login)).map((a) => this.askRepos(a)));
  }

  /** Null when gh did not say: then nothing changes. */
  private async signedIn(): Promise<Account[] | null> {
    const r = await this.gh(["auth", "status", "--json", "hosts"]);
    this.ghMissing = r.missing;
    if (r.missing) return null;
    let hosts: Record<string, { state?: string; error?: string; host?: string; login?: string }[]>;
    try {
      ({ hosts } = JSON.parse(r.stdout) as { hosts: typeof hosts });
    } catch {
      if (!this.closing.signal.aborted) console.error(`gh auth status could not be read (exit ${r.code})`);
      return null;
    }
    return Object.entries(hosts ?? {}).flatMap(([host, list]) =>
      list.flatMap((a) => (a.login ? [{ host, login: a.login, state: a.state === "success" ? "ok" : a.state === "timeout" || NO_NETWORK.test(a.error ?? "") ? "unreachable" : "signed-out" } satisfies Account] : [])),
    );
  }

  private async askRepos(a: Account): Promise<void> {
    const r = await this.as(a, ["api", "--hostname", a.host, "--paginate", REPOS_PATH, "--jq", REPO_LINE]);
    if (this.closing.signal.aborted) return;
    if (!r || r.code !== 0) {
      const refused = !r || /HTTP 401|Bad credentials/i.test(r.stderr);
      if (!refused) console.error(`GitHub did not give the repos of ${a.login} (exit ${r.code})`);
      return this.write(() => this.setState({ ...a, state: refused ? "signed-out" : "unreachable" }));
    }
    const rows = r.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as [string, string, boolean, boolean, boolean, string | null, string | null, (boolean | null)?]);
    const { db } = this.deps;
    this.write(() => {
      db.prepare("DELETE FROM github_repos WHERE host = ? AND login = ?").run(a.host, a.login);
      const put = db.prepare("INSERT OR IGNORE INTO github_repos (host, login, owner, name, private, archived, fork, default_branch, pushed_at, push) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      for (const [owner, name, isPrivate, archived, fork, branch, pushedAt, push] of rows) put.run(a.host, a.login, owner, name, Number(isPrivate), Number(archived), Number(fork), branch, pushedAt, push == null ? null : Number(push));
      db.prepare("UPDATE github_accounts SET state = 'ok', checked_at = ? WHERE host = ? AND login = ?").run(new Date().toISOString(), a.host, a.login);
    });
  }

  /** Run gh as this account, whichever one is active in gh. Null = gh has no sign-in for it any more. */
  async as({ host, login }: { host: string; login: string }, args: readonly string[], more: Pick<ExecOptions, "input" | "timeoutMs" | "signal"> = {}): Promise<ExecResult | null> {
    const token = await this.token({ host, login });
    if (token === null) return null;
    const r = await this.gh(args, host === "github.com" ? { GH_TOKEN: token } : { GH_ENTERPRISE_TOKEN: token, GH_HOST: host }, more);
    if (r.code !== 0 && /HTTP 401|Bad credentials/i.test(r.stderr)) this.tokens.delete(`${host} ${login}`);
    return r;
  }

  /** Only ever in memory, and for a short time: else every question to GitHub starts gh twice. */
  private readonly tokens = new Map<string, { token: string; until: number }>();

  /** For one call: hand it on in an environment and forget it. Null = no sign-in. */
  async token({ host, login }: { host: string; login: string }): Promise<string | null> {
    const key = `${host} ${login}`;
    const known = this.tokens.get(key);
    if (known && known.until > Date.now()) return known.token;
    const r = await this.gh(["auth", "token", "--hostname", host, "--user", login]);
    const token = r.stdout.trim();
    if (r.code !== 0 || token === "") return null;
    this.tokens.set(key, { token, until: Date.now() + TOKEN_MS });
    return token;
  }

  gh(args: readonly string[], extra: NodeJS.ProcessEnv = {}, more: Pick<ExecOptions, "timeoutMs" | "signal" | "onStderr" | "input"> = {}): Promise<ExecResult> {
    const env: NodeJS.ProcessEnv = { ...(this.deps.env ?? process.env) };
    // A token in the environment would hide the accounts the user signed in with.
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_DEBUG"]) delete env[name];
    // One installed while the app runs is found where its installer put it.
    const program = this.deps.command === "gh" ? (findGh() ?? "gh") : this.deps.command;
    return exec(program, args, { env: { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", ...extra }, timeoutMs: 120_000, ...more, signal: more.signal ? AbortSignal.any([more.signal, this.closing.signal]) : this.closing.signal });
  }

  private setState(a: Account): void {
    this.deps.db.prepare("INSERT INTO github_accounts (host, login, state) VALUES (?, ?, ?) ON CONFLICT (host, login) DO UPDATE SET state = excluded.state").run(a.host, a.login, a.state);
  }

  private write(work: () => void): void {
    const { db } = this.deps;
    db.exec("BEGIN IMMEDIATE");
    try {
      work();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
