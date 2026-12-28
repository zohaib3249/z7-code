export const HIDDEN = "(hidden)";
/** The words before are kept, so one sees what stood there. */
const VALUES: readonly RegExp[] = [
  /(\b[\w.-]*(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|credentials?|auth[_-]?key|encryption[_-]?key)[\w.-]*["']?\s*(?:=|:(?!\/\/))\s*)("[^"\n]*"|'[^'\n]*'|[^\s"',;&|<>(){}]+)/gi,
  /(\b(?:--?(?:password|pass|token|secret|api-key))[ =])("[^"\n]*"|'[^'\n]*'|[^\s"',;&|]+)/gi,
  /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer |basic |token )?)([^\s"',;]+)/gi,
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)([^\s@/]+)(?=@)/gi,
];
const WHOLE: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk[-_][A-Za-z0-9_-]{20,}/g,
  /\bATATT[A-Za-z0-9_=-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /** Of a login, as /etc/shadow has it. */
  /\$(?:1|2[aby]|5|6|y)\$[^\s:]{10,}/g,
];
/** Names a value rather than being one: `password: null`, `token=$TOKEN`. */
const NO_VALUE = /^["']?(?:|null|none|true|false|yes|no|\d{1,4}|<[^>]*>|\$\{?\w+\}?|\*+|\(hidden\)|REDACTED)["']?$/i;

/** These and nothing else: where the user lets agents see passwords, those the app keeps still stay with it. */
export const without = (text: string, secrets: readonly string[]): string => secrets.reduce((out, s) => (s.length >= 4 ? out.replaceAll(s, HIDDEN) : out), text);

/** Only what is a key or the password in an address by its form. Code that talks about passwords stays as it is. */
export function certain(text: string): string {
  let out = text;
  for (const re of WHOLE) out = out.replace(re, HIDDEN);
  return out.replace(VALUES.at(-1)!, (all: string, before: string, value: string) => (NO_VALUE.test(value) || /[{}$<>]/.test(value) ? all : `${before}${HIDDEN}`));
}

/** Before a text goes to an agent or into the history: values that look like passwords or keys are taken out. In doubt they go. */
export function masked(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.replaceAll(s, HIDDEN);
  for (const re of WHOLE) out = out.replace(re, HIDDEN);
  for (const re of VALUES) out = out.replace(re, (all: string, before: string, value: string) => (NO_VALUE.test(value) ? all : `${before}${HIDDEN}`));
  // A variable of a pod: the name stands on the line above.
  return out.replace(/(name:\s*["']?[\w.-]*(?:pass|pwd|secret|token|key|credential)[\w.-]*["']?\s*\n\s*(?:- )?value:\s*)(\S.*)/gi, `$1${HIDDEN}`).replace(/("name":\s*"[\w.-]*(?:pass|pwd|secret|token|key|credential)[\w.-]*",\s*"value":\s*)"(?:[^"\\]|\\.)*"/gi, `$1"${HIDDEN}"`);
}

/** Colours, moves of the cursor and a line that is drawn over itself: only what one would see in the end. */
export const plainText = (text: string): string => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]/g, "").replace(/\r+\n/g, "\n").replace(/[^\n]*\r(?!\n)/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
