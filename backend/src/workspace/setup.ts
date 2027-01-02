import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallHelp, RepoName, SetupView } from "../../../shared/work.ts";
import { GH, GIT, installPlan } from "../github/setupTools.ts";
import { type Installable, system } from "../system/index.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Clones } from "../git/clones.ts";
import { parseRemote } from "../git/remote.ts";
import type { GitHub } from "../github/github.ts";
import { AppError } from "../lib/errors.ts";
import { isWholePath, pathStart, withHome } from "../lib/folders.ts";
import { exec } from "../lib/exec.ts";
import { lookAt, type SkillsRepoLook } from "../settings/findRules.ts";
import type { SettingsStore } from "../settings/store.ts";

export interface SetupDeps {
  store: ChatStore;
  github: GitHub;
  settings: SettingsStore;
  clones: Clones;
  claude: () => Promise<SetupView["claude"]>;
}

/** How it is installed by hand here. */
function helpFor(what: Installable): InstallHelp {
  const { tries, note } = installPlan(what);
  return { tries, note, shell: system.shellKind() === "posix" ? "terminal" : "powershell" };
}

/** The page waits for the answer. */
const RULES_MS = 10 * 60_000;

/** What this computer has and what is still missing before the first chat. */
export class Setup {
  private readonly deps: SetupDeps;

  constructor(deps: SetupDeps) {
    this.deps = deps;
  }

  async view(): Promise<SetupView> {
    const { github, claude } = this.deps;
    const [git, gh, now] = await Promise.all([exec("git", ["--version"], { timeoutMs: 10_000 }), github.gh(["--version"], {}, { timeoutMs: 10_000 }), claude()]);
    // Installed while this page was open.
    if (!gh.missing && github.ghMissing && !github.refreshing) void github.refresh();
    // On a Mac without the developer tools there is a `git` that only says to install them.
    const gitMissing = git.missing || git.code !== 0;
    return { gitMissing, ghMissing: gh.missing, ...(gitMissing ? { gitInstall: helpFor(GIT) } : {}), ...(gh.missing ? { ghInstall: helpFor(GH) } : {}), signIn: github.signIn.state, claude: now, suggestedFolder: this.suggestedFolder() };
  }

  /** Where most of the user's repos are, else a new folder. */
  suggestedFolder(): string {
    const count = new Map<string, number>();
    for (const p of this.deps.store.listProjects()) count.set(dirname(p.rootPath), (count.get(dirname(p.rootPath)) ?? 0) + 1);
    const [most] = [...count].sort((a, b) => b[1] - a[1]);
    return most && most[0] !== homedir() ? most[0] : join(homedir(), "Work");
  }

  /** What the skills repo in use holds, or another folder that may become it. */
  lookAtRules(given: string | null): SkillsRepoLook | null {
    const path = given ?? this.deps.settings.get().teamRepo;
    if (path === null) return null;
    if (!isWholePath(path)) throw new AppError("bad_request", `Write the whole path of the folder, ${pathStart()}.`);
    return lookAt(withHome(path));
  }

  /** A folder, or a repo on GitHub: used from here if it is here, cloned if not. */
  async useRules(given: string | null): Promise<void> {
    const { settings, clones, store } = this.deps;
    const text = given?.trim() ?? "";
    if (text === "") return void settings.update({ teamRepo: null });
    if (isWholePath(text)) return void settings.update({ teamRepo: text });
    const repo = readName(text);
    if (!repo) throw new AppError("bad_request", `Write the repo as "owner/name", or the path of its folder ${pathStart()}.`);
    const projectId = await clones.use(repo, (id) => id);
    try {
      await clones.bring(projectId, AbortSignal.timeout(RULES_MS));
    } finally {
      await clones.tidy(projectId);
    }
    const path = store.getProject(projectId)!.rootPath;
    if (!lookAt(path).usable) throw new AppError("bad_request", `${repo.name} does not look like a skills repo: it has no folder called "global" or "repos". It stays in your list of repos. Pick another one here.`);
    settings.update({ teamRepo: path });
  }
}

function readName(text: string): RepoName | null {
  const short = /^([\w-][\w.-]*)\/([\w.-]+)$/.exec(text);
  return short ? { host: "github.com", owner: short[1]!, name: short[2]!.replace(/\.git$/, "") } : parseRemote(text);
}
