import { looks } from "../guardrails/looks.ts";
import { type Command, readCommandLine, unquoted } from "../guardrails/shell.ts";
import { refusedCommand } from "../runs/readOnly.ts";
import { isSecretPath } from "../tools/guards.ts";

// What a command of an agent would do on a server or in a cluster. `looks` is a short list of what surely changes
// nothing; whatever isn't on it, or can't be read clearly, counts as a change and the user is asked.

export type Does = "looks" | "changes" | "destroys";

/** Of the commands that only look on this computer, those that also do on a server and never wait for a key. */
const NAMES = new Set("ls cat head tail wc grep egrep fgrep rg pwd cd echo printf true false test [ which type whereis stat du df diff cmp comm cut tr nl basename dirname realpath readlink column sort uniq md5sum sha1sum sha256sum shasum jq uname whoami id nproc tree file date hostname sed awk find".split(" "));
const has = (args: readonly string[], ...no: RegExp[]) => args.some((a) => no.some((r) => r.test(a)));
const first = (args: readonly string[]) => args.find((a) => !a.startsWith("-")) ?? "";

/** What only servers have. */
function looksThere({ words: [name = "", ...args] }: Command): boolean {
  switch (name) {
    case "uptime":
    case "free":
    case "lscpu":
    case "lsblk":
    case "vmstat":
    case "iostat":
    case "who":
    case "w":
    case "last":
    case "groups":
      return true;
    case "ps":
      // With `e` it also shows what programs were started with, passwords too.
      return !has(args, /^[a-zA-Z]*[eE][a-zA-Z]*$/, /^-[a-zA-Z]*E/);
    case "ss":
      return !has(args, /^-[a-zA-Z]*[KDF]/, /^--(kill|diag|filter)/);
    case "netstat":
      return !has(args, /^-[a-zA-Z]*c/, /^--continuous/);
    case "journalctl":
      return !has(args, /^--(vacuum|rotate|flush|sync|relinquish|smart|setup|update|cursor-file|root|image|directory|file)/, /^-[a-zA-Z]*[DM]/);
    case "dmesg":
      return args.every((a) => /^(-[THtkuxLP]+|--(ctime|human|time-format=\w+|level=[\w,]+|color=never|nopager))$/.test(a));
    case "systemctl":
      return /^(status|is-active|is-enabled|is-failed|list-units|list-unit-files|list-timers|list-sockets)$/.test(first(args)) && !has(args, /^--(root|image|host)/, /^-H/);
    case "ip":
      return args.every((a) => /^(-[46sdhjp]+|-(br|brief|stats|json|pretty)|a|addr|address|r|route|link|neigh|show|dev|[\w.-]+)$/.test(a)) && !has(args, /^(add|del|delete|set|flush|change|replace|append|exec|netns|monitor|batch)$|^-(b|batch|n|netns|a|all)$/);
    case "docker":
    case "podman":
      if (args[0] === "compose") return /^(ps|logs|images|ls|top|version)$/.test(args[1] ?? "");
      if (/^(container|image|volume|network)$/.test(args[0] ?? "")) return /^(ls|list|inspect|logs|top)$/.test(args[1] ?? "");
      return /^(ps|logs|images|inspect|top|port|version|info|diff|history)$/.test(args[0] ?? "") || (args[0] === "stats" && args.includes("--no-stream"));
    default:
      return false;
  }
}

/** What the shell would only put together over there can't be judged here: variables, `$( )`, `{a,b}`, names from `*` that could be options. */
function isOpen(text: string): boolean {
  const bare = unquoted(text);
  if (/[$`{}]|<\(|\\\n|<</.test(bare)) return true;
  return bare.split(/[\s;|&()]+/).some((w) => /^[*?[]/.test(w) || (w.startsWith("-") && /[*?[]/.test(w)));
}

/** Files with passwords or keys, that no agent gets to see. */
const SECRET = /^\/etc\/(g?shadow|sudoers)\b|\/environ$|\/ssh_host_\w+_key$|^\/etc\/ssl\/private\b|\/\.my\.cnf$|\/\.vault-token$|^\/etc\/(kubernetes|rancher)\/.*(conf|yaml)$|^\/(var\/)?run\/secrets\b|\/kubeconfig$/;
export const isSecretThere = (path: string): boolean => SECRET.test(path) || isSecretPath(path);
export const namesSecret = (command: string): boolean =>
  command.replace(/\\\r?\n/g, " ").replace(/["'\\]/g, "").split(/[\s;|&()<>{}=,:`]+/).some((w) => w !== "" && isSecretThere(w));

export function doesOnServer(command: string): Does {
  if (destroys(command)) return "destroys";
  const { commands } = readCommandLine(command);
  // The parser takes `sudo` away to look behind it. As another user even reading is more than looking.
  if (/(^|[\s;|&(])(sudo|doas|su|pkexec|runuser|env|xargs|exec|eval|watch|timeout|nohup)(\s|$)/.test(unquoted(command))) return "changes";
  if (commands.length === 0 || isOpen(command) || commands.some((c) => c.reads.some((r) => r.startsWith("/dev/")) || c.writes.some((w) => w !== "/dev/null"))) return "changes";
  if (commands.some((c) => !looksThere(c) && !(NAMES.has(c.words[0]!) && looks(c)))) return "changes";
  return refusedCommand(command, { command: looksThere, file: () => false }) === null ? "looks" : "changes";
}

/** Read in the text as it stands, so it is also found inside `sh -c "…"`, a piece of Python or a query. */
const DESTROYS: readonly RegExp[] = [
  /\b(mkfs(\.\w+)?|wipefs|blkdiscard|shred|fdisk|sfdisk|sgdisk|parted|cryptsetup|lvremove|vgremove|pvremove|mdadm)\b/,
  /\bdd\b[^;|&\n]*\bof=\/dev\//,
  />\s*\/dev\/(sd|hd|vd|xvd|nvme|disk|mapper|mmcblk)/,
  /\b(shutdown|poweroff|halt|reboot|telinit)\b|\binit\s+[06]\b|\bsystemctl\b[^;|&\n]*\b(poweroff|reboot|halt|kexec|rescue|emergency)\b/,
  // Nobody could get in afterwards.
  /\bsystemctl\b[^;|&\n]*\b(stop|disable|mask)\b[^;|&\n]*\b(sshd?|network\w*|NetworkManager)\b|\bservice\s+(sshd?|network\w*)\s+stop\b|\biptables\b[^;|&\n]*\s(-F|--flush|-P)\b|\bnft\s+flush\b|\bufw\s+(enable|reset)\b|\bip\s+link\s+set\b[^;|&\n]*\bdown\b/,
  /\b(zfs|zpool|btrfs\s+subvolume)\s+(destroy|delete)\b/,
  /\bdrop\s+(database|schema|table|user|role|keyspace|collection|index|view|owned)\b|\btruncate\s+(table\s+)?["'`\w.]+\s*(;|"|'|$)|\bdelete\s+from\s+["'`\w.]+\s*(;|"|'|$)/i,
  /\bdropdb\b|\bdropuser\b|\bmysqladmin\b[^;|&\n]*\bdrop\b|dropDatabase|\.drop\(|deleteMany\(\s*\{?\s*\}?\s*\)|\bflush(all|db)\b/i,
  /\bdocker\b[^;|&\n]*\b(prune|volume\s+(rm|remove))\b|\bcompose\b[^;|&\n]*\bdown\b[^;|&\n]*(\s-v\b|--volumes)|\bdocker\b[^;|&\n]*\brm\b[^;|&\n]*\s-\w*v/,
  /\b(userdel|deluser|groupdel|delgroup)\b|\bcrontab\s+(-\w+\s+)*-r\b/,
  /\bterraform\b[^;|&\n]*\bdestroy\b|\bhelm\b[^;|&\n]*\b(uninstall|delete)\b|\baws\b[^;|&\n]*\b(delete|terminate|remove|purge)\b|\baws\s+s3\b[^;|&\n]*\b(rm|rb)\b|\bkubectl\b[^;|&\n]*\b(delete|drain|replace\s+--force)\b/,
  /\brsync\b[^;|&\n]*--(delete|remove)/,
  /\b(rmtree|shutil\.rmtree|rimraf|unlinkSync|rmSync)\b/,
  /\bgit\b[^;|&\n]*\b(clean\s+-\w*f|reset\s+--hard|push\s+[^;|&\n]*(--force|-f\b))/,
  /\b(kill|killall|pkill)\b[^;|&\n]*\s-1(\s*$|\s*[;|&\n])/,
  /:\s*\(\s*\)\s*\{/,
  // What runs only shows over there.
  /\|\s*(sudo\s+(-\S+\s+)*)?(ba|z|da|k|fi)?sh\b|\|\s*(sudo\s+)?(python[\d.]*|perl|ruby|node|php)\b|\bbase64\s+(-d|-D|--decode)|\beval\b|\b(ba|z|da|k)?sh\s+(-\w+\s+)*<\(|\bsource\s+<\(/,
];
export function destroys(command: string): boolean {
  const plain = command.replace(/\\\r?\n/g, " ").replace(/\\(.)/g, "$1");
  const bare = plain.replace(/["']/g, "");
  // Taken apart by quotes (`r''m`) or not, it is the same to the shell.
  if (DESTROYS.some((r) => r.test(plain) || r.test(bare))) return true;
  const { commands } = readCommandLine(command);
  // The program itself comes out of a variable.
  if (commands.some((c) => /[$]/.test(c.words[0] ?? ""))) return true;
  if (commands.some(({ words: [name, ...args] }) => (name === "find" && has(args, /^-delete$/)) || (name !== undefined && /^(chmod|chown|chgrp)$/.test(name) && has(args, /^-\w*R/, /^--recursive/) && args.some((a) => /^(\/[^/]*\/?\*?|~\/?|\.\.?\/?|\*)$/.test(a))))) return true;
  return [...bare.matchAll(/\brm\s+([^;|&\n)]*)/g)].some(([, rest = ""]) => {
    const args = rest.split(/\s+/).filter(Boolean);
    return has(args, /^-\w*[rR]/, /^--(recursive|no-preserve-root)/) || args.some((a) => !a.startsWith("-") && /[*$?]|^~\/?$/.test(a));
  });
}

// ---------- kubectl ----------

/** These would lead it to another cluster or sign in as somebody else. */
const ELSEWHERE = /^--(context|cluster|kubeconfig|server|user|token|as|as-group|as-uid|username|password|certificate-authority|client-\w+|insecure\S*|tls-\S+|cache-dir|profile\S*|kuberc|auth-provider\S*)(=|$)/;
const LOOK_FLAGS = /^(-n|--namespace|-A|--all-namespaces|-o|--output|-l|--selector|--field-selector|--sort-by|--show-labels|--no-headers|--tail|--since|--since-time|-c|--container|--all-containers|-p|--previous|--timestamps|--prefix|--limit-bytes|--max-log-requests|--revision|--types|--for|--ignore-not-found|-L|--label-columns|--chunk-size|--containers|--api-group|--api-version|--api-resource|--namespaced|--verbs|--recursive|--show-events|--request-timeout|--client|--show-managed-fields|--list|-q|--quiet)(=.*)?$/;
const VERBS = /^(get|describe|logs|top|version|explain|events|api-resources|api-versions|cluster-info|rollout|auth|apply|create|delete|scale|autoscale|set|label|annotate|patch|replace|expose|run|exec|cp|cordon|uncordon|drain|taint|diff|wait|debug)$/;
const NOT_HERE = /^(edit|port-forward|proxy|attach|config|plugin|completion|kustomize|certificate|alpha|ctx|ns)$/;
const isSecretType = (word: string) => word.toLowerCase().split(/[,/]/).some((t) => /^secrets?(\.|$)/.test(t));

export interface KubeJudged {
  does: Does;
  /** Never, whatever the user picked. The text is for the agent. */
  refuse: string | null;
}
export function doesInCluster(args: readonly string[], /** The user lets agents see passwords. */ sees = false): KubeJudged {
  const no = (refuse: string): KubeJudged => ({ does: "changes", refuse });
  const cut = args.indexOf("--");
  const own = cut < 0 ? args : args.slice(0, cut);
  const inside = cut < 0 ? [] : args.slice(cut + 1);
  const [verb = "", ...rest] = own;
  if (verb.startsWith("-")) return no("Begin with what kubectl should do, like get or logs. Options come after it.");
  if (NOT_HERE.test(verb)) return no(`“kubectl ${verb}” can't be used here, as it changes settings of this computer, stays open or waits for a person.`);
  if (!VERBS.test(verb)) return no(`“kubectl ${verb}” is not known here.`);
  if (own.some((a) => ELSEWHERE.test(a) || /^-[a-zA-Z]*s/.test(a))) return no("The cluster is chosen with `cluster`. Leave out options that lead to another one or sign in as somebody else.");
  if (own.some((a) => /^(-[a-zA-Z]*(w|it|ti|i|t)|--(watch|watch-only|stdin|tty))(=true)?$/.test(a)) || (verb === "logs" && own.some((a) => /^-[a-zA-Z]*f|^--follow/.test(a)))) return no("Nothing can stay open here. Leave out -f, -w, -i and -t.");
  // An address can name a secret in ways that can't all be known.
  if (own.some((a) => /^--raw/.test(a))) return no("--raw can't be used here. Ask with get or describe.");
  const words = rest.filter((a) => !a.startsWith("-"));
  if (!sees && (words.some(isSecretType) || (verb === "create" && /^token$/.test(words[0] ?? "")))) return verb === "delete" ? { does: "destroys", refuse: null } : no("Secrets of a cluster are never shown to an agent. Tell the user which one is needed; they can look at it themselves.");
  if (!sees && [...own, ...inside].some((a) => namesSecret(a))) return no("This names a file with passwords or keys, and those are never opened. Tell the user what is needed from it.");
  if (own.some((a) => /-file(=|$)/.test(a) || /^(-f|--filename)$/.test(a)) && !own.some((a, i) => /^(-f|--filename)$/.test(a) && own[i + 1] === "-")) return no("Files of this computer can't be named here. Give the text in `yaml` and use `-f -`.");
  if (own.some((a) => /^--filename=(?!-$)|^-f./.test(a) || /^(-k|--kustomize)/.test(a))) return no("Files of this computer can't be named here. Give the text in `yaml` and use `-f -`.");
  if (verb === "cp") return no("Files can't be copied between a pod and this computer from here.");
  if (verb === "exec" || inside.length > 0) return { does: destroys([...rest, ...inside].join(" ")) ? "destroys" : "changes", refuse: null };
  const named = (words[0] ?? "").toLowerCase();
  if (verb === "drain" || (verb === "replace" && has(own, /^--force/)) || has(own, /^--prune/)) return { does: "destroys", refuse: null };
  // A pod is made again by what it belongs to; all else is gone.
  if (verb === "delete") return { does: /^(pods?|po|jobs?)(\/|$)/.test(named) && !named.includes(",") && !has(own, /^--all/, /^-A/, /^-l/, /^--(selector|field-selector)/) && words.length > (named.includes("/") ? 0 : 1) ? "changes" : "destroys", refuse: null };
  if (verb === "scale" && has(own, /^--replicas=0$/)) return { does: "destroys", refuse: null };
  const looksOnly =
    /^(get|describe|logs|top|version|explain|events|api-resources|api-versions)$/.test(verb) || (verb === "cluster-info" && words.length === 0) || (verb === "rollout" && /^(status|history)$/.test(words[0] ?? "")) || (verb === "auth" && words[0] === "can-i");
  return { does: looksOnly && cut < 0 && rest.every((a) => !a.startsWith("-") || LOOK_FLAGS.test(a)) ? "looks" : "changes", refuse: null };
}

