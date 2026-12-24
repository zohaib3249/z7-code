import { type GitAccess, gitProblem } from "../git/access.ts";
import { git } from "../git/git.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { FolderWatch } from "../workspace/watch.ts";
import type { RulesCopy } from "./copy.ts";
import type { RulesNews } from "./types.ts";

const EVERY_MS = 10 * 60_000;
/** A name of our own, so none of the user's branches or remotes is moved. */
const REF = "refs/z7/newest";
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Brings what colleagues changed in the team rules repo into the user's folder of it. Only when Git can simply move
 * the folder forward; what the user changed there, committed or not, stays as it is.
 * And tells the pages when a file there changes, whoever did it.
 */
export class NewestRules {
  private readonly deps: { copy: RulesCopy; changes: Changes; /** Its path in Settings. */ folder: () => string | null; access: () => Pick<GitAccess, "run"> };
  private news: RulesNews = { at: null, state: "none", said: null };
  private running: Promise<RulesNews> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private off: (() => void) | undefined;
  private readonly live: FolderWatch;
  offline: () => boolean = () => false;

  constructor(deps: NewestRules["deps"]) {
    this.deps = deps;
    this.live = new FolderWatch(() => (deps.changes.tell("rules"), deps.changes.tell("agents")));
  }

  start(): void {
    let folder = this.deps.folder();
    this.off = this.deps.changes.listen((what) => {
      if (what !== "settings" || folder === this.deps.folder()) return;
      folder = this.deps.folder();
      this.live.stop();
      this.look();
      void this.get();
    });
    this.timer = setInterval(() => {
      this.look();
      if (!this.offline()) void this.get();
    }, EVERY_MS);
    this.timer.unref();
    this.look();
    void this.get();
  }
  stop(): void {
    this.off?.();
    this.live.stop();
    clearInterval(this.timer);
  }
  private look(): void {
    const folder = this.deps.folder();
    if (folder !== null) this.live.look(folder);
  }
  view(): RulesNews {
    return this.news;
  }

  /** Two askers share it. Never rejects: what went wrong is part of the answer. */
  get(): Promise<RulesNews> {
    this.running ??= this.once()
      .catch((err: unknown): Omit<RulesNews, "at"> => {
        if (!(err instanceof AppError)) console.error("the skills repo could not be brought up to date", err);
        return { state: "failed", said: err instanceof AppError ? err.message : "It could not be brought up to date. It is tried again in a few minutes." };
      })
      .then((news) => {
        this.running = null;
        this.news = { at: new Date().toISOString(), ...news };
        this.deps.changes.tell("rules");
        if (news.state === "updated") this.deps.changes.tell("agents");
        return this.news;
      });
    return this.running;
  }

  private async once(): Promise<Omit<RulesNews, "at">> {
    const where = await this.deps.copy.repo().catch((err: unknown) => {
      if (err instanceof AppError && err.code === "conflict") return null;
      throw err;
    });
    if (where === null) return { state: "none", said: null };
    const { root, name } = where;
    const say = async (args: string[]) => {
      const r = await git(root, args, { timeoutMs: 30_000 });
      return r.code === 0 ? r.stdout.trim() : null;
    };
    const { result } = await this.deps.access().run(root, name, (url) => ["-c", "core.hooksPath=/dev/null", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--end-of-options", url, `+HEAD:${REF}`], { timeoutMs: 120_000 });
    if (result.code !== 0) {
      const problem = gitProblem(result);
      throw new AppError("busy", problem === "network" ? "GitHub can't be reached, so changes of colleagues are not here yet. It is tried again in a few minutes." : problem === "denied" ? "None of your GitHub accounts may read the skills repo. Ask its owner for access." : "Git could not get what is new. It is tried again in a few minutes.");
    }
    const count = Number((await say(["rev-list", "--count", `HEAD..${REF}`])) ?? Number.NaN);
    if (count === 0) return { state: "current", said: null };
    if (Number.isNaN(count)) return { state: "failed", said: "The folder has no commit yet, so there is nothing to bring up to date. Clone it again." };
    const waiting = `${plural(count, "change")} of colleagues ${count === 1 ? "is" : "are"} not in your folder yet`;
    const branch = await say(["symbolic-ref", "-q", "--short", "HEAD"]);
    const main = (await say(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]))?.replace(/^origin\//, "") ?? null;
    if (branch === null || (main === null ? !["main", "master"].includes(branch) : branch !== main)) return { state: "behind", said: `${waiting}, because it is ${branch === null ? "not on a branch" : `on the branch ${branch}`}. Go to ${main ?? "main"} there and they come by themselves.` };
    if ((await say(["merge-base", "--is-ancestor", "HEAD", REF])) === null) return { state: "behind", said: `${waiting}, because it has commits that are only on this computer. Push them, or bring both together in Git yourself.` };
    // Git refuses by itself when it would have to write over something that is not committed.
    const moved = await git(root, ["-c", "core.hooksPath=/dev/null", "-c", "merge.autoStash=false", "merge", "-q", "--ff-only", REF], { timeoutMs: 60_000 });
    if (moved.code !== 0) {
      const own = (await say(["status", "--porcelain"])) !== "";
      return { state: "behind", said: own ? `${waiting}, because you changed the same files there and did not commit. Your changes were not touched. Commit them or take them back, then they come by themselves.` : `${waiting}: Git could not write them. Look at the folder in a terminal.` };
    }
    return { state: "updated", said: `${plural(count, "change")} of colleagues came in` };
  }
}
