import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";

// Rules that hold in every mode, whatever the user or the repo's settings allow. They stop an honest
// mistake, not a determined attack: a script can still do what its command line doesn't show.
// These texts are read by Claude and shown in the chat under the refused step.

export const SECRET_FILE_MESSAGE =
  "Blocked: this looks like a file with passwords or keys, and Z7 Code never opens those. Don't look for another way in. If the value is needed, tell the user which file it is in and let them handle it.";
export const PUSH_MAIN_MESSAGE =
  "Blocked: Z7 Code never pushes or merges into main or master. Push your own branch and let the user merge it.";
export const PUSH_UNCLEAR_MESSAGE =
  "Blocked: write out which branch you push, for example `git push origin my-branch`. Z7 Code checks that it isn't main or master.";
export const ADD_ALL_MESSAGE =
  "Blocked: with -f, git also takes in files the repo leaves out, like those with passwords or keys. Add without -f, or name each file you mean.";
export const OTHERS_VALUES_MESSAGE =
  "Blocked: with -E or e, ps also shows the passwords and keys other programs were started with. List them without it, for example `ps aux`.";
export const SHOWS_SECRET_MESSAGE =
  "Blocked: this would show passwords or keys, and the user keeps those from agents. If the value is needed, tell the user where it is and let them handle it.";
export const SETTINGS_MESSAGE =
  "Blocked: only the user can change what Claude is allowed to do in this repo (.claude settings). Tell them what you would change.";

const PROTECTED = new Set(["main", "master"]);

const SAMPLE_ENV = /\.(example|sample|template|dist)$/;
const SECRET_NAMES: readonly RegExp[] = [
  /^\.env([.*?].*)?$/,
  /^[^.].*\.env$/,
  /^[^.].*\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/,
  /^[._]netrc$/,
  /^\.(pypirc|pgpass|htpasswd|git-credentials|databrickscfg|dockercfg|credentials\.json)$/,
  /^credentials(\.json|\.csv)?$/,
  /^client_secret.*\.json$/,
  /^service[-_]?account.*\.json$/,
  /access_?keys?.*\.csv$/,
  /recovery[-_]codes?/,
  /^secrets\.(json|toml)$/,
  /^local_settings\.py$/,
  /^(?!settings\.)[^.].*\.local\.json$/,
];
/** Code, not files: `process.env` in a command line. */
const NOT_FILES = new Set(["process.env", "import.meta.env"]);
const SECRET_FOLDERS = new Set([".ssh", ".aws", ".gnupg", ".kube", "keychains"]);
const SECRET_PLACES = [".config/gh/", ".docker/config.json"];

/** The same list for Claude's own rules, so its searches skip these files too. */
export const SECRET_READ_RULES: readonly string[] = [
  ...["env", "env.local", "env.dev", "env.development", "env.qa", "env.staging", "env.prod", "env.production", "env.test"].map((n) => `Read(//**/.${n})`),
  ...["pem", "key", "p12", "pfx", "jks", "keystore", "ppk", "kdbx"].map((e) => `Read(//**/*.${e})`),
  ...["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".netrc", ".pypirc", ".pgpass", ".git-credentials", ".databrickscfg", "credentials.json", "local_settings.py", "client_secret*.json", "*accessKeys*.csv", "*recovery-code*", "*recovery_code*"].map((n) => `Read(//**/${n})`),
  ...["ssh", "aws", "gnupg", "kube"].map((d) => `Read(//**/.${d}/**)`),
];

export function isSecretPath(path: string): boolean {
  const p = path.toLowerCase().replaceAll("\\", "/");
  const parts = p.split("/").filter(Boolean);
  if (parts.some((part) => SECRET_FOLDERS.has(part))) return true;
  if (SECRET_PLACES.some((place) => p.includes(place))) return true;
  const name = parts.at(-1) ?? "";
  if (NOT_FILES.has(name) || SAMPLE_ENV.test(name)) return false;
  if (SECRET_NAMES.some((re) => re.test(name))) return true;
  // A pattern such as `.e*` that the shell would turn into `.env`.
  return /^\..*[*?[]/.test(name) && globMatches(name, ".env");
}

function globMatches(glob: string, name: string): boolean {
  const re = glob.replace(/\[[^\]]*\]?/g, "?").replace(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${re}$`).test(name);
}

/** The reason a tool call is refused, or null when these rules have nothing against it. */
export function guardToolUse(tool: string, input: Record<string, unknown>, cwd: string, mainBranches: readonly string[] = [], /** The user lets agents see passwords. */ seesSecrets = false): string | null {
  if (typeof input.command === "string") return guardCommand(input.command, mainBranches, seesSecrets);
  for (const key of ["file_path", "notebook_path", "path"]) {
    const given = input[key];
    if (typeof given !== "string" || given === "") continue;
    const path = resolve(cwd, given.replace(/^~(?=\/|$)/, homedir()));
    // A link with a harmless name can point at a secret file.
    if (!seesSecrets && (isSecretPath(path) || isSecretPath(realPath(path)))) return SECRET_FILE_MESSAGE;
    if (tool !== "Read" && tool !== "Grep" && tool !== "Glob" && (isClaudeSettings(path) || isClaudeSettings(realPath(path)))) return SETTINGS_MESSAGE;
  }
  if (seesSecrets) return null;
  // A connected tool names its files in its own way.
  if (tool.startsWith("mcp__") && Object.values(input).some((v) => typeof v === "string" && v.length < 1000 && !/\s/.test(v) && isSecretPath(v.replace(/^file:\/\//, "")))) return SECRET_FILE_MESSAGE;
  if (tool === "Grep" && typeof input.glob === "string" && input.glob.split(/[\s,{}]+/).some((g) => g !== "" && isSecretPath(g))) return SECRET_FILE_MESSAGE;
  return null;
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path; // not there (yet)
  }
}

const isClaudeSettings = (path: string) => /\/\.claude\/settings[^/]*\.json$/i.test(path) || basename(path) === ".mcp.json";

export function guardCommand(command: string, mainBranches: readonly string[] = [], seesSecrets = false): string | null {
  // As the shell reads it, roughly: lines joined, quotes and escapes gone.
  const plain = command.replace(/\\\r?\n/g, " ").replace(/["'\\]/g, "");
  if (!seesSecrets && plain.split(/[\s;|&()<>{}=,:`]+/).some((word) => word !== "" && isSecretPath(word))) return SECRET_FILE_MESSAGE;
  const commands = plain.replace(/\d*[<>]+&?\s*[^\s;|&]+/g, " ").split(/[;|&()`\n]+/);
  for (const c of commands) {
    const words = c.split(/\s+/).filter(Boolean);
    const refusal = guardGit(words, mainBranches);
    if (refusal) return refusal;
    if (seesSecrets) continue;
    if (showsOthersValues(words)) return OTHERS_VALUES_MESSAGE;
    if (showsSecret(words.join(" "))) return SHOWS_SECRET_MESSAGE;
  }
  return null;
}

/** Asks a safe place of passwords for what is in it. Their names may be listed. */
function showsSecret(line: string): boolean {
  return (
    /(^|[\s/])security\s+(.*\s)?(dump-keychain|export|find-(generic|internet)-password\b.*\s-\w*[wg])/.test(line) ||
    /(^|[\s/])(kubectl|oc)\s+(.*\s)?(get|edit|view)\s+(.*[\s,])?secrets?\b(.*\s)?(-o|--output|--template)(?![\s=]*(name|wide)\b)/.test(line) ||
    /(^|[\s/])(kubectl|oc)\s+(.*\s)?get\s+(.*\s)?(-o|--output)(?![\s=]*(name|wide)\b)[\s=]?\S+\s+(.*[\s,])?secrets?\b/.test(line) ||
    /(^|[\s/])aws\s+(.*\s)?(secretsmanager\s+(batch-)?get-secret-value|ssm\s+get-parameter\S*\s.*--with-decryption|ecr\s+get-login-password|configure\s+(get|export-credentials))/.test(line) ||
    /(^|[\s/])(gh\s+auth\s+token|gcloud\s+(auth\s+(application-default\s+)?print-|secrets\s+versions\s+access)|vault\s+(kv\s+get|read)|op\s+(read|item\s+get)|git\s+credential\s+fill)/.test(line)
  );
}

/** `ps -E`, `ps eww`: the secrets of connected tools stand there. `ps -e` and `ps -ef` are something else. */
function showsOthersValues(words: string[]): boolean {
  const at = words.findIndex((w) => !/^\w+=/.test(w) && !/^(sudo|env|command|exec|xargs|time|nice|nohup|watch|then|do|else|if|while|!|sh|bash|zsh|-\w+)$/.test(w));
  if (at < 0 || words[at]!.split("/").at(-1) !== "ps") return false;
  const [first = "", ...more] = words.slice(at + 1);
  return /^[A-Za-z]*[eE][A-Za-z]*$/.test(first) || [first, ...more].some((w) => /^-[A-DF-NP-SV-Za-gh-km-np-su-z]*E/.test(w));
}

/** Git and push options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

function guardGit(words: string[], mainBranches: readonly string[]): string | null {
  for (let i = 0; i < words.length; i++) {
    const program = words[i]!.split("/").at(-1);
    if (program === "gh" && words[i + 1] === "pr" && words.slice(i + 2).includes("merge")) return PUSH_MAIN_MESSAGE;
    if (program === "gh" && words[i + 1] === "api" && words.slice(i + 2).some((w) => /(^|\/)merges?(\?|$)/.test(w))) return PUSH_MAIN_MESSAGE;
    if (program !== "git") continue;
    // A short name for push, made on the spot.
    if (words.slice(i + 1).some((w) => /^alias\./i.test(w))) return PUSH_UNCLEAR_MESSAGE;
    let at = i + 1;
    while (words[at]?.startsWith("-")) at += GIT_VALUE_OPTIONS.has(words[at]!) ? 2 : 1;
    if ((words[at] === "add" || words[at] === "stage") && takesIgnored(words.slice(at + 1))) return ADD_ALL_MESSAGE;
    if (words[at] === "push") return guardPush(words.slice(at + 1), mainBranches);
  }
  return null;
}

/** `git add -f` of more than files named one by one. Those are looked at by name before. */
function takesIgnored(args: string[]): boolean {
  if (!args.some((a) => a === "--force" || /^-[A-Za-z]*f/.test(a))) return false;
  const names = args.filter((a) => !a.startsWith("-"));
  return names.length === 0 || args.some((a) => a === "--all" || a.startsWith("--pathspec") || /^-[A-Za-z]*A/.test(a)) || names.some((n) => /[*?[$]|\/$/.test(n) || !/[^./]\.[^./]+$/.test(n));
}

function guardPush(args: string[], mainBranches: readonly string[]): string | null {
  const names: string[] = [];
  let tags = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--all" || a === "--mirror" || a === "--branches") return PUSH_MAIN_MESSAGE;
    if (a === "--tags") tags = true;
    if (PUSH_VALUE_OPTIONS.has(a)) i += 1;
    else if (!a.startsWith("-")) names.push(a);
  }
  const branches = names.slice(1); // the first one is the remote
  if (branches.length === 0) return tags ? null : PUSH_UNCLEAR_MESSAGE;
  for (const spec of branches) {
    const target = spec.replace(/^\+/, "").split(":").at(-1)!.replace(/^refs\/heads\//, "").toLowerCase();
    if (PROTECTED.has(target) || mainBranches.some((b) => b.toLowerCase() === target)) return PUSH_MAIN_MESSAGE;
    if (target === "" || target === "head" || target === "@" || /[$*]/.test(target)) return PUSH_UNCLEAR_MESSAGE;
  }
  return null;
}
