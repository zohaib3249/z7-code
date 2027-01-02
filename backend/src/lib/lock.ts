import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { withInstalled } from "../providers/install.ts";
import { DEFAULT_PORT, DEVICES_PORT, readConfig } from "../config.ts";
import { OLD_DB, OLD_NAME } from "./oldName.ts";
import type { Closes } from "../guardrails/rules.ts";
import { VITE_DEV_PORT } from "../ws/origin.ts";
import { DATABASE_PORTS, SERVER_PORTS } from "./databasePorts.ts";
import { BWRAP, bwrapArgs, makeStartFiles, START_FOLDERS } from "./lockLinux.ts";
import { realPath } from "./realPath.ts";

// What an agent starts runs closed off from the app: Claude, the commands it runs, the page of a repo, and git (a
// repo can name programs for git to start). macOS keeps the lock on everything started from there, also on a program
// that cuts itself loose. It is open for all but what would press the user's buttons. See "The lock" in docs/design.md.

const LOCK = "/usr/bin/sandbox-exec";
/** Where the app is when nobody says otherwise: a second copy of it may be the one the user works with. */
const USUAL_PORTS = [DEFAULT_PORT, 5310, DEVICES_PORT];
/** Programs the app starts by name. Another one with that name, found first, would run without the lock. */
const STARTED_BY_NAME = ["node", "git", "gh", "claude", "cp", "ps", "lsof", "security", ...["codex", "cursor-agent", "gemini", "agy", "grok", "opencode", "curl", "npm", "bash", "sh"] /* to install the other programs and sign in: that runs like the user's own terminal */];
/** Read by every shell the user opens, the terminal in the app too. */
const SHELL_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout", ".bash_profile", ".bash_login", ".bashrc", ".profile"];
const APP_CODE = ["backend", "frontend", "shared", "desktop", "remote", "node_modules", "package.json"].map((name) => join(import.meta.dirname, "../../..", name));
/** The Windows app used to unpack itself here before its backend moved natively to Windows. Old install folders that are still around are left readable so the app can clean them up. */
const UNPACKED = join(import.meta.dirname, "../../../../..");
const PACKED = basename(UNPACKED) === ".z7-code-app" ? [UNPACKED] : [];
/** As the Mac app all of it lies in one bundle, with the window and a Node of its own. */
const BUNDLE = bundleOf(import.meta.dirname);
/** What the window of the Mac app keeps in the app's folder: parts of chats could be in there. */
const WINDOW = "window";
/** Who the app is in the private network of the user (`link/helper.ts`). */
export const NETWORK_FOLDER = "tailscale";
/**
 * Sockets of the user's open connections to servers (servers/ssh.ts): whoever reaches one is signed in there. A socket's
 * path has 104 letters at most, and ssh adds 17 while it makes one.
 */
export function sshFolderOf(dataDir: string): string {
  const at = join(realPath(dataDir), "ssh");
  return at.length <= 70 ? at : join(realPath("/tmp"), `z7-ssh-${createHash("sha256").update(at).digest("hex").slice(0, 16)}`);
}
/** Copies of the file with all chats (db/backups.ts). */
export const BACKUPS_FOLDER = "backups";
/** They open ports of this computer to others. Our own is made from `remote/`. */
const OPENS_WAYS = String.raw`/([Tt]ailscaled?|z7-remote)$`;
/** What opens the saved sign-ins (`keychain.ts`). */
export const SIGN_IN_KEY = "sign-ins.key";
/** Where there is no Keychain: the saved sign-ins, sealed. */
export const SAVED_SIGN_INS = "saved-sign-ins.json";
/** In the app's folder, not even to be read: the key, and the chats of all repos. */
const PRIVATE = [SIGN_IN_KEY, SAVED_SIGN_INS, `${SIGN_IN_KEY}.new`, ...["", "-wal", "-shm", "-journal"].flatMap((end) => [`z7.db${end}`, `${OLD_DB}${end}`])];
/** Claude Code can't do without these, so "never run" them stays with the check of the command line. */
const NEEDED = new Set(["sh", "bash", "zsh", "env", "git", "ps", "node", "claude", "security", "sandbox-exec"]);
/** Installs write here whatever they like. */
const INSTALLED = String.raw`/(node_modules|\.git|\.?venv|site-packages)/`;
/** Parts of the app's folder that git writes in for the app. */
const GIT_FOLDERS = ["worktrees", "snapshots", "previews", "rules-copies", "looks"];

/** Guardrails that say never, held here for what a script does inside. `roots` = where their paths begin. */
export interface Closed {
  roots: readonly string[];
  rules: readonly Closes[];
  /** The user lets agents do everything: only the app's own data stays closed (`freeProfile`). */
  free?: true;
}

/**
 * For an agent program that may do things without asking us: it is not held to what it says, but to this. Only where
 * something is needed is open; see "The fence" in docs/design.md.
 */
export interface Fence {
  /** It writes nowhere else. The chat's folder is only in here when the chat may change files. */
  writes: readonly string[];
  /** In those, but still not here. */
  but: readonly string[];
  /** Of the home folder and the app's it reads this, what is in `writes`, and what tools are made of. */
  reads: readonly string[];
  /** In here a file that is called like a secret is the repo's own, such as a key made for its tests. */
  sample?: readonly string[];
  /** Programs it needs for its own sign-in, though they are closed for others. */
  needs?: readonly string[];
  /** Where the user's own programs are on this computer. */
  closedPorts?: readonly number[];
  /** It reaches no other computer, also not by asking for its name. */
  offline?: boolean;
  /** The user lets agents see files with passwords. */
  secrets?: boolean;
}

/** Told on Windows, which has no such lock. Programs that agents start still can't use the app: it asks who started them (ws/peer.ts). */
export const LOCK_NOTICE = "On Windows, what agents run is not closed off from your files, as Windows has no such lock. It runs with your rights, as a program you start yourself would.";

let app: { dataDir: string; ports: readonly number[] } | undefined;
let known: { key: string; profile: string }[] = [];
let works = false;
/** The last time it did not work: asked again after a while. */
let failed = 0;

/** Call at start-up. Until then the lock is around what the settings say. */
export function lockAround(dataDir: string, port: number, devicesPort: number = DEVICES_PORT): void {
  app = { dataDir, ports: [port, devicesPort] };
  if (process.platform === "linux") makeStartFiles(homedir());
  known = [];
}

/** Windows has no lock for single programs: there agents run as the user, and the app refuses programs it started (ws/peer.ts). */
const isOff = () => process.platform === "win32";

/** Why nothing of an agent can be started, for the user; null = it can. `what` = what was not started. */
export function lockProblem(what: string, /** It needs the fence too. */ fenced = false): string | null {
  if (isOff()) return null;
  if (fenced && !hasFence()) return `${what} was not started. Z7 Code can only close it off from your files on a Mac so far.`;
  if (works) return null;
  const why = `${what} was not started. Z7 Code closes off what agents run, so that it can't press your buttons in this app`;
  if (process.platform === "linux") return linuxProblem(why);
  if (process.platform !== "darwin") return `${why}. That does not work on this kind of computer.`;
  const refused = `${why}, and this Mac did not allow that. Start Z7 Code from a normal terminal window; if that doesn't help, restart the Mac.`;
  if (Date.now() - failed < 10_000) return refused;
  try {
    execFileSync(LOCK, ["-p", profileFor([]), "/usr/bin/true"], { stdio: ["ignore", "ignore", "pipe"], timeout: 20_000 });
    works = true;
    return null;
  } catch (err) {
    console.error("the lock around agents does not work", err);
    failed = Date.now();
    return refused;
  }
}

/** Only macOS holds a program to single files and ports. */
export const hasFence = (): boolean => process.platform === "darwin";

function linuxProblem(why: string): string | null {
  if (!isProgram(BWRAP)) return `${why}. For that it needs the program bubblewrap. Install it in a terminal with: sudo apt install bubblewrap. Then try again.`;
  try {
    execFileSync(BWRAP, [...linuxArgs([]), "/bin/true"], { stdio: ["ignore", "ignore", "pipe"], timeout: 20_000 });
    works = true;
    return null;
  } catch (err) {
    console.error("the lock around agents does not work", err);
    return `${why}, and this computer did not allow that. Ask whoever runs it to allow “unprivileged user namespaces”.`;
  }
}
const linuxArgs = (open: readonly string[], closed?: Closed): string[] => {
  const { dataDir } = place();
  return bwrapArgs({ dataDir, open, hidden: [...PRIVATE, WINDOW, NETWORK_FOLDER, BACKUPS_FOLDER], fixed: [...APP_CODE, ...PACKED, ...[...SHELL_FILES, ...START_FOLDERS].map((f) => join(homedir(), f)), sharedOf()], accounts: accountsOf(dataDir), servers: sshFolderOf(dataDir), ...(closed?.free ? { free: true } : {}) });
};

/** False on Windows, which has no lock for single programs. */
export const isLocked = (): boolean => !isOff();

/**
 * The same command behind the lock. `open` = folders of the app it may write in all the same.
 * Whoever starts something of an agent asks `lockProblem` before.
 */
export function locked(command: string, args: readonly string[], { env = process.env, cwd, open = [], closed, fence }: { env?: NodeJS.ProcessEnv | undefined; cwd?: string | undefined; open?: readonly string[]; closed?: Closed | undefined; fence?: Fence | undefined } = {}): [string, string[]] {
  // One that is not there fails as it would without the lock.
  const program = find(command, env.PATH ?? "", cwd);
  // An account of the app: Claude Code writes in the folder of its own one.
  if (env.CLAUDE_CONFIG_DIR && isIn(realPath(env.CLAUDE_CONFIG_DIR), realPath(accountsOf(place().dataDir)))) open = [...open, env.CLAUDE_CONFIG_DIR];
  if (isOff() || program === null) return [command, [...args]];
  if (process.platform === "linux") {
    if (fence !== undefined) throw new Error("there is no fence on Linux: ask lockProblem first");
    return [BWRAP, [...linuxArgs(open, closed), program, ...args]];
  }
  return [LOCK, ["-p", profileFor(fence?.writes ?? open, closed, fence), program, ...args]];
}

/** For git that the app runs. Without a working lock no agent runs either, and looking at a repo must still be possible. */
export function lockedGit(args: readonly string[], env: NodeJS.ProcessEnv, program = "git"): [string, string[]] {
  return lockProblem("Git") === null ? locked(program, args, { env, open: GIT_FOLDERS.map((f) => join(place().dataDir, f)) }) : [program, [...args]];
}

let lookKnown: { dataDir: string; tmp: string; of: Map<string, string> } | null = null;
/**
 * The same for git that only looks. macOS reads the rules anew for each program, and the ones above are long: they take
 * several times as long as the look. These are few and closer: no network, and nothing is written but git's own data at
 * `data` and what is made for a moment. Null = not here; then it is `lockedGit`.
 */
export function lockedLook(args: readonly string[], program: string, data: string): [string, string[]] | null {
  if (process.platform !== "darwin" || isOff() || !isAbsolute(program) || !/\/\.git(\/|$)/.test(data) || lockProblem("Git") !== null) return null;
  const { dataDir } = place();
  const tmp = realPath(tmpdir());
  if (lookKnown?.dataDir !== dataDir || lookKnown.tmp !== tmp || lookKnown.of.size > 500) lookKnown = { dataDir, tmp, of: new Map() };
  let profile = lookKnown.of.get(data);
  if (profile === undefined) lookKnown.of.set(data, (profile = lookProfile({ dataDir, data, tmp })));
  return [LOCK, ["-p", profile, program, ...args]];
}
export function lookProfile({ dataDir, data, tmp }: { dataDir: string; data: string; tmp: string }): string {
  const own = realPath(dataDir);
  const servers = sshFolderOf(dataDir);
  const each = (kind: "literal" | "subpath", paths: readonly string[]) => paths.map((p) => `(${kind} ${JSON.stringify(p)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny job-creation)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny hid-control)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny mach-priv-task-port)",
    "(deny file-write*)",
    `(allow file-write* ${each("subpath", ["/dev", "/private/tmp", tmp, data])})`,
    // Later ones count, so the app's folder stays closed also where git's data claims to be in it.
    `(deny file-write* ${each("subpath", [own, ...APP_CODE.map(realPath), realPath(accountsOf(dataDir)), realPath(sharedOf())])})`,
    `(allow file-write* ${each("subpath", GIT_FOLDERS.map((f) => join(own, f)))})`,
    `(deny file-read* ${each("literal", PRIVATE.map((f) => join(own, f)))} ${each("subpath", [join(own, WINDOW), join(own, NETWORK_FOLDER), join(own, BACKUPS_FOLDER), servers])})`,
  ].join("\n");
}

/** Where the sign-ins of more than one account lie (`accounts/accounts.ts`). Not in the app's folder, as each program writes in its own. */
export const accountsOf = (dataDir: string): string => `${dataDir.replace(/\/+$/, "")}-accounts`;
/** What several copies of the app on one computer know together (`accounts/everywhere.ts`): where their accounts lie. */
export const sharedOf = (home = homedir()): string => join(home, process.platform === "darwin" ? "Library/Application Support/Z7 Code Accounts" : ".config/z7-code-accounts");
const isIn = (path: string, folder: string) => path.startsWith(folder + sep);

function place(): NonNullable<typeof app> {
  if (!app) {
    const { dataDir, port, devicesPort } = readConfig();
    app = { dataDir, ports: [port, devicesPort] };
  if (process.platform === "linux") makeStartFiles(homedir());
  }
  return app;
}

const appPorts = (): number[] => [...new Set([...place().ports, VITE_DEV_PORT, ...USUAL_PORTS])].filter((p) => p > 0);
/** The app itself answers there. */
export const isAppPort = (port: number): boolean => appPorts().includes(port);

function profileFor(open: readonly string[], closed?: Closed, fence?: Fence): string {
  const key = JSON.stringify([open, closed, fence]);
  let found = known.find((k) => k.key === key);
  if (!found) {
    if (closed?.free) {
      found = { key, profile: freeProfile({ dataDir: place().dataDir, ports: [...new Set([...place().ports, ...USUAL_PORTS])].filter((p) => p > 0), open }) };
      known = [...known.slice(-50), found];
      return found.profile;
    }
    found = { key, profile: lockProfile({ dataDir: place().dataDir, ports: [...appPorts(), ...DATABASE_PORTS, ...SERVER_PORTS], open }) };
    // Not tried first like the guardrails below: if macOS doesn't take it, nothing starts.
    if (fence !== undefined) found.profile += `\n${fenceProfile(fence, { dataDir: place().dataDir })}`;
    const more = closed === undefined ? "" : closedProfile(closed);
    if (more !== "") {
      try {
        // With one line macOS can't read nothing would start any more.
        execFileSync(LOCK, ["-p", `${found.profile}\n${more}`, "/usr/bin/true"], { stdio: "ignore", timeout: 20_000 });
        found.profile += `\n${more}`;
      } catch (err) {
        console.error("macOS did not take the guardrails of a chat; they are only checked before each action", err);
      }
    }
    known = [...known.slice(-50), found];
  }
  return found.profile;
}

export function lockProfile({ dataDir, ports, open, home = homedir(), path = process.env.PATH ?? "", bundle = BUNDLE }: { dataDir: string; ports: readonly number[]; open: readonly string[]; home?: string; path?: string; bundle?: string | null }): string {
  const data = realPath(dataDir);
  const folders = [data, ...APP_CODE.map(realPath), ...(bundle === null ? [] : [realPath(bundle)]), realPath(join(home, "Library/LaunchAgents")), realPath(sharedOf(home))];
  const files = [...SHELL_FILES.map((f) => join(home, f)), ...withInstalled({ PATH: path }, home).split(delimiter).filter((d) => isAbsolute(d) && !/^\/(usr\/s?bin|s?bin|System|var|Library\/Apple)(\/|$)/.test(d)).flatMap((d) => STARTED_BY_NAME.map((name) => join(d, name)))].flatMap((f) => [join(realPath(dirname(f)), basename(f)), realPath(f)]);
  // Moving a folder further up would take what is in it out from under these rules.
  const above = [...folders, ...files].flatMap(parents);
  const servers = sshFolderOf(dataDir);
  const mine = open.map(realPath).filter((f) => f.startsWith(data + sep) || f === servers);
  const accounts = realPath(accountsOf(dataDir));
  const account = open.map(realPath).filter((f) => isIn(f, accounts));
  const each = (kind: "literal" | "subpath", paths: readonly string[]) => [...new Set(paths)].map((p) => `(${kind} ${JSON.stringify(p)})`).join(" ");
  const at = (side: "local" | "remote") => ports.map((p) => `(${side} ip "*:${p}")`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    // It belongs to the system and only looks. Behind the lock macOS would not start it.
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
    // The app and its page, and the user's own ways to a database. Nor be there in their place: the browser would take
    // that for the page, and a program would tell it the password.
    `(deny network-outbound ${at("remote")})`,
    `(deny network-bind ${at("local")})`,
    // Others that would run something for it, outside: a login on this computer, the user's open tmux, macOS itself.
    '(deny network-outbound (remote ip "localhost:22") (remote unix-socket (regex #"^/private/tmp/tmux-[0-9]+/default$")))',
    "(deny job-creation)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny hid-control)",
    // Only what was started behind this lock can be stopped or taken over.
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny mach-priv-task-port)",
    "(allow mach-priv-task-port (target same-sandbox))",
    `(deny file-write* ${each("subpath", folders)} ${each("literal", files)})`,
    `(deny file-write-unlink ${each("literal", above)})`,
    `(deny file-write* ${each("subpath", [accounts])})`,
    // Its folder is not to be moved: a link in its place would lead the app to other files.
    ...(account.length === 0 ? [] : [`(allow file-write* ${each("subpath", account)})`, `(deny file-write-unlink ${each("literal", account.flatMap((f) => [f, join(f, ".gemini"), join(f, "opencode")]))})`]),
    `(deny file-read* ${each("literal", PRIVATE.map((f) => join(data, f)))} ${each("subpath", [join(data, WINDOW), join(data, NETWORK_FOLDER), join(data, BACKUPS_FOLDER)])})`,
    ...(mine.includes(servers) ? [] : [`(deny file-read* file-write* (subpath ${JSON.stringify(servers)}))`, `(deny network-outbound (remote unix-socket (subpath ${JSON.stringify(servers)})))`]),
    `(deny process-exec* (regex #"${OPENS_WAYS}"))`,
    ...(mine.length === 0 ? [] : [`(allow file-write* ${each("subpath", mine)})`]),
  ].join("\n");
}

/** They run as the administrator, and macOS starts none of those behind any lock. Each asks for the password itself. */
const ASKS_ITSELF = ["/bin/ps", "/usr/bin/sudo", "/usr/bin/su", "/usr/bin/crontab", "/usr/bin/top", "/usr/bin/login", "/usr/bin/at"];
/**
 * With "Agents may do everything": all of the computer is open. What stays closed is the app itself, or an agent could press
 * the user's buttons, read the chats of other repos, and take the saved sign-ins.
 */
export function freeProfile({ dataDir, ports, open }: { dataDir: string; ports: readonly number[]; open: readonly string[] }): string {
  const data = realPath(dataDir);
  const servers = sshFolderOf(dataDir);
  const accounts = realPath(accountsOf(dataDir));
  const each = (kind: "literal" | "subpath", paths: readonly string[]) => [...new Set(paths)].map((p) => `(${kind} ${JSON.stringify(p)})`).join(" ");
  const mine = open.map(realPath).filter((f) => isIn(f, data) || isIn(f, accounts));
  return [
    "(version 1)",
    "(allow default)",
    `(allow process-exec ${each("literal", ASKS_ITSELF)} (with no-sandbox))`,
    `(deny network-outbound ${ports.map((p) => `(remote ip "*:${p}")`).join(" ")})`,
    `(deny network-bind ${ports.map((p) => `(local ip "*:${p}")`).join(" ")})`,
    `(deny file-write* ${each("subpath", [data, accounts, realPath(sharedOf())])})`,
    `(deny file-write-unlink ${each("literal", [data, accounts].flatMap(parents))})`,
    `(deny file-read* ${each("literal", PRIVATE.map((f) => join(data, f)))} ${each("subpath", [join(data, WINDOW), join(data, NETWORK_FOLDER), join(data, BACKUPS_FOLDER), servers])})`,
    `(deny network-outbound (remote unix-socket (subpath ${JSON.stringify(servers)})))`,
    ...(mine.length === 0 ? [] : [`(allow file-write* ${each("subpath", mine)})`]),
  ].join("\n");
}

/**
 * Git is left out: it has to be able to take over what others changed there, or a merge breaks off half done. Git by
 * itself is seen in the check before each action.
 */
export function closedProfile({ roots, rules }: Closed, path = process.env.PATH ?? ""): string {
  const git = gitPrograms(path);
  const but = git === "" ? "" : ` (require-not (process-path-regex #"${git}"))`;
  return rules
    .flatMap((rule) => {
      if (rule.how === "run") {
        const name = rule.program.toLowerCase();
        if (NEEDED.has(name)) return [];
        // `npm` is a link to `npm-cli.js`; a link to a program with quite another name also stands for others.
        const real = path.split(delimiter).filter(isAbsolute).map((d) => join(d, rule.program)).filter(isProgram).map(realPath).filter((p) => basename(p).toLowerCase().startsWith(name));
        return [`(deny process-exec* (regex #"/${pattern(rule.program)}$")${real.map((p) => ` (literal ${JSON.stringify(p)})`).join("")})`];
      }
      if (/["\[\]{}()!\\]/.test(rule.path)) return [];
      const outside = /^[~/]/.test(rule.path);
      const deep = rule.path.includes("/");
      const fixed = rule.path.split("/").slice(0, rule.path.split("/").findIndex((p) => /[*?]/.test(p)) >>> 0).join("/");
      return (outside ? ["/"] : [...new Set(roots.map(realPath))]).flatMap((root) => {
        if (root.includes('"')) return [];
        const full = rule.path.replace(/^~(?=\/|$)/, homedir());
        const start = root === "/" ? "^" : `^${pattern(root, false)}/`;
        const places = [`(regex #"${start}${deep || outside ? "" : "(.*/)?"}${pattern(full)}(/.*)?$")`];
        // Where a link on the way leads.
        const there = realPath(outside ? full : join(root, rule.path));
        if (fixed === rule.path && !there.startsWith(root === "/" ? full : join(root, "/"))) places.push(`(subpath ${JSON.stringify(there)})`);
        const what = `(require-any ${places.join(" ")})${rule.path.includes("node_modules") || rule.path.includes("venv") ? "" : ` (require-not (regex #"${INSTALLED}"))`}${but}`;
        const from = outside ? fixed.replace(/^~/, homedir()) : join(root, fixed);
        const above = deep && fixed !== "" ? [...(fixed === rule.path ? [] : [from]), ...parents(from)] : [];
        return [
          `(deny file-write* (require-all ${what}))`,
          // Names may be listed, or `git status` and searches fail.
          ...(rule.how === "open" ? [`(deny file-read-data (require-all ${what} (vnode-type REGULAR-FILE)))`] : []),
          // Moved away, it would be open under its new name.
          ...(above.length === 0 ? [] : [`(deny file-write-unlink (require-all (require-any ${above.map((p) => `(literal ${JSON.stringify(p)})`).join(" ")})${but}))`]),
        ];
      });
    })
    .join("\n");
}

/** Folders in the home folder that tools are made of. Everything there with a dot is, but for these. */
const TOOLS_AT_HOME = ["Library/Keychains", "Library/Python", "Library/pnpm", "Library/Java", "Library/Developer", "Library/Android", "go/pkg"];
/** Sign-ins, and what was said in other programs. */
const PRIVATE_AT_HOME = [".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".password-store", ".claude", ".claude.json", ".codex", ".cursor", ".gemini", ".grok", ".t3", ".Trash", ".config/gh", ".config/gcloud", ".config/opencode", ".local/share/opencode", ".local/state/opencode"];
const PRIVATE_NAMES = String.raw`/\.(z7-code[^/]*|${OLD_NAME}[^/]*|[^/]*_history|zsh_sessions)(/|$)`;
/** As in `tools/guards.ts`. Without letters in brackets: `anyCase` puts them there. */
const SECRET_FILES = [String.raw`/\.env(\.[^/]*)?$`, String.raw`/[^/.][^/]*\.(env|pem|key|p12|pfx|jks|keystore|ppk|kdbx)$`, String.raw`/id_(rsa|dsa|ecdsa|ed25519)$`, String.raw`/[._]netrc$`, String.raw`/\.(pypirc|pgpass|htpasswd|git-credentials|databrickscfg|dockercfg|credentials\.json)$`, String.raw`/credentials(\.json|\.csv)?$`, String.raw`/client_secret[^/]*\.json$`, String.raw`/service[-_]?account[^/]*\.json$`, String.raw`/[^/]*access_?keys?[^/]*\.csv$`, String.raw`/[^/]*recovery[-_]codes?[^/]*$`, String.raw`/secrets\.(json|toml)$`, String.raw`/local_settings\.py$`, String.raw`/\.(ssh|aws|gnupg|kube)/`];
const SAMPLES = String.raw`\.(example|sample|template|dist)$`;
/** What sends to GitHub and other computers, and what starts something outside of the lock for it. Fetching goes with it. */
const SENDS = ["gh", "ssh", "scp", "sftp", "git-remote-[^/]+", "git-credential-[^/]+", "docker", "podman", "colima", "limactl", "kubectl", "security"];
/** Names of other computers, and the log. Any other socket leads to a program that is not behind the lock. */
const SOCKETS = ["/private/var/run/mDNSResponder", "/private/var/run/syslog"];

const anyCase = (regex: string) => regex.replace(/[a-z]/g, (ch) => `[${ch}${ch.toUpperCase()}]`);

export function fenceProfile({ writes, but, reads, sample = [], needs = [], closedPorts = [], offline = false, secrets = false }: Fence, { dataDir, home = homedir(), path = process.env.PATH ?? "" }: { dataDir: string; home?: string; path?: string }): string {
  const each = (paths: readonly string[]) => [...new Set(paths.map(realPath))].map((p) => `(subpath ${JSON.stringify(p)})`).join(" ");
  const at = realPath(home);
  const any = (...parts: string[]) => `(require-any ${parts.filter(Boolean).join(" ")})`;
  const own = each(writes);
  const tools = each([...TOOLS_AT_HOME.map((f) => join(at, f)), ...path.split(delimiter).filter((d) => isAbsolute(d) && realPath(d) !== at)]);
  const kept = any(each([...PRIVATE_AT_HOME.map((f) => join(at, f)), dataDir]), `(regex #"${anyCase(PRIVATE_NAMES)}")`);
  const dots = `(require-all (regex #"^${pattern(at, false)}/\\.") (require-not ${kept}))`;
  const secret = `${any(...SECRET_FILES.map((r) => `(regex #"${anyCase(r)}")`))} (require-not (regex #"${anyCase(SAMPLES)}")) (require-not (regex #"${INSTALLED}"))`;
  const runs = SENDS.filter((p) => !needs.includes(p)).join("|");
  return [
    `(deny file-write* (require-not ${any(own, '(regex #"^/dev/(null|zero|tty[^/]*|ptmx|dtracehelper|stdout|stderr|fd/[0-9]+)$")')}))`,
    // Also not by moving away the folder they are in.
    ...(but.length === 0 ? [] : [`(deny file-write* ${each(but)})`, ...literals(but.map(realPath).flatMap((b) => parents(b).filter((p) => writes.map(realPath).some((w) => p === w || p.startsWith(w + sep)))))]),
    `(deny file-read-data (require-all (vnode-type REGULAR-FILE) ${any(each([at, dataDir]))} (require-not ${any(own, each(reads), tools, dots)})))`,
    // Also not to be moved: under another name it would be open.
    ...(secrets ? [] : [`(deny file-read-data file-write* (require-all ${any(each([at, dataDir, ...writes, ...reads]))}${sample.length === 0 ? "" : ` (require-not ${any(each(sample))})`} ${secret}))`]),
    `(deny process-exec* (regex #"/(${anyCase(runs)})$"))`,
    `(deny network-outbound (require-all (remote unix-socket) (require-not (require-any ${[...writes.map(realPath).map((p) => `(remote unix-socket (subpath ${JSON.stringify(p)}))`), ...SOCKETS.map((p) => `(remote unix-socket (path-literal ${JSON.stringify(p)}))`)].join(" ")}))))`,
    ...(closedPorts.length === 0 ? [] : [`(deny network-outbound ${closedPorts.map((p) => `(remote ip "localhost:${p}")`).join(" ")})`]),
    ...(offline ? ["(deny network*)"] : []),
  ].join("\n");
}

const literals = (paths: readonly string[]) => (paths.length === 0 ? [] : [`(deny file-write-unlink ${[...new Set(paths)].map((p) => `(literal ${JSON.stringify(p)})`).join(" ")})`]);

/** What `fenceProfile` lets it read, asked before macOS is: a refusal then says why. */
export function fenceReads({ writes, reads }: Fence, path: string, { dataDir = place().dataDir, home = homedir() }: { dataDir?: string; home?: string } = {}): boolean {
  const real = realPath(path);
  const inside = (folder: string) => real === realPath(folder) || real.startsWith(realPath(folder).replace(/\/$/, "") + sep);
  return [...writes, ...reads].some(inside) || !(inside(home) || inside(dataDir));
}
export function fenceWrites({ writes, but }: Fence, path: string): boolean {
  const real = realPath(path);
  const inside = (folder: string) => real === realPath(folder) || real.startsWith(realPath(folder).replace(/\/$/, "") + sep);
  return writes.some(inside) && !but.some(inside);
}

/** For macOS: `*.sql`, in small and capital letters, as the disk doesn't tell them apart. */
const pattern = (path: string, wild = true) =>
  [...path.normalize("NFC")].map((ch) => (/[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : ch === "*" && wild ? "[^/]*" : ch === "?" && wild ? "[^/]" : /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch)).join("").replaceAll("[^/]*[^/]*", ".*");

/** The git programs of this computer; `/usr/bin/git` only starts the one of Xcode. */
function gitPrograms(path: string): string {
  const found = [...path.split(delimiter).filter((d) => isAbsolute(d) && !d.startsWith("/usr/bin")).map((d) => join(d, "git")), "/var/db/xcode_select_link/usr/bin/git", "/Library/Developer/CommandLineTools/usr/bin/git"].filter(isProgram).map(realPath).filter((p) => p.endsWith("/bin/git") && !p.includes('"'));
  const homes = [...new Set(found.map((p) => dirname(dirname(p))))];
  return homes.length === 0 ? "" : `^(${homes.map((h) => pattern(h, false)).join("|")})/(bin/git|libexec/git-core/[^/]+)$`;
}

/** The outermost "Some Name.app" a path is in. */
export function bundleOf(path: string): string | null {
  return /^(.*?\.app)\/Contents\//.exec(join(path, "/"))?.[1] ?? null;
}

const parents = (path: string): string[] => (dirname(path) === path ? [] : [dirname(path), ...parents(dirname(path))]);

const programs = new Map<string, { program: string; at: number }>();
const PROGRAM_MS = 10_000;

function find(command: string, path: string, cwd = process.cwd()): string | null {
  const places = command.includes("/") ? [resolve(cwd, command)] : path.split(delimiter).map((d) => resolve(cwd, d, command));
  // git is started many times a second: where it was a moment ago it still is.
  const key = places.join(delimiter);
  const known = programs.get(key);
  if (known && Date.now() - known.at < PROGRAM_MS) return known.program;
  const program = places.find(isProgram) ?? null;
  if (programs.size > 200) programs.clear();
  if (program !== null) programs.set(key, { program, at: Date.now() });
  return program;
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
