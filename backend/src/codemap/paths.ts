// Addresses: as code answers them and as code asks for them.

/** "/api/" and "users/" are "/api/users/". */
export function joinPath(...parts: readonly string[]): string {
  let out = "";
  for (const p of parts) if (p !== "") out = out === "" ? p : `${out.replace(/\/+$/, "")}/${p.replace(/^\/+/, "")}`;
  return out === "" ? "" : `/${out.replace(/^\/+/, "").replace(/\/{2,}/g, "/")}`;
}

/** Every framework writes its places in another way: <int:id>, :id, {id:int}, (?P<id>\\d+), [id]. Here all are {id}, and {id*} for all that follows. */
export function plainPath(path: string): string {
  return path
    .replace(/\(\?:[^()]*\)\?/g, "")
    .replace(/\(\?P?<(\w+)>(?:[^()]|\([^()]*\))*\)/g, "{$1}")
    .replace(/<path:(\w+)>/g, "{$1*}")
    .replace(/<(?:[\w.()"', |]+:)?(\w+)>/g, "{$1}")
    .replace(/\{(\w+):path\}|\{\*+(\w+)\}/g, (_, a: string, b: string) => `{${a ?? b}*}`)
    .replace(/\{(\w+)(?::[^{}]*(?:\{[^}]*\}[^{}]*)*|\?|=[^}]*)\}/g, "{$1}")
    .replace(/(^|\/):(\w+)(?:\((?:[^()]|\([^()]*\))*\))?([*+])?\??/g, (_, before: string, name: string, all: string) => `${before}{${name}${all ? "*" : ""}}`)
    .replace(/\/\*(\w+)$/, "/{$1*}");
}

/** What is asked for, without its server and what stands behind "?". Null = no address, or somebody else's. */
export function askedPath(text: string): string | null {
  let path = text.trim();
  const host = /^(?:https?|wss?):\/\/([^/{]*)/.exec(path);
  if (host) {
    if (host[1] !== "" && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|testserver|test|10\.0\.2\.2)(:|$)/.test(host[1]!)) return null;
    path = path.slice(host[0].length).replace(/^\{\}(:?(\d+|\{\}))?/, "");
  } else path = path.replace(/^(\{\})+(?=\/)/, "");
  // What is put in right behind a word is what stands behind "?".
  path = path.replace(/[?#].*$/, "").replace(/([\w-])(\{\})+$/, "$1");
  if (!/^\/?[\w@{}\-.:/~%*[\]$]*$/.test(path) || !/[A-Za-z]/.test(path.replaceAll("{}", ""))) return null;
  return path.startsWith("/") ? path : path.startsWith("{}") || path.includes(":") ? null : `/${path}`;
}

/** By its parts. "*" = anything, "**" = anything to the end. */
export function partsOf(path: string): string[] {
  return path
    .replace(/^[A-Z|]+ /, "")
    .replace(/^\^|\$$/g, "")
    .replace(/\(\?P<\w+>(?:[^()]|\([^()]*\))*\)/g, "{}")
    .replace(/\\/g, "")
    .split("/")
    .filter((p) => p !== "")
    .map((p) => (/^\*|^\{\*|\*\}?$|^\[\.\.\.|:path[}>]?$|^<path:/.test(p) ? "**" : /[{}<>[\]()*]|^:/.test(p) ? "*" : p.toLowerCase()));
}

/** 0 = it is not meant. Higher = closer. What both say plainly counts most. */
export function fits(asked: readonly string[], answered: readonly string[]): number {
  let worth = 1;
  for (let i = 0; i < Math.max(asked.length, answered.length); i++) {
    const [a, b] = [asked[i], answered[i]];
    if (b === "**") return worth;
    if (a === undefined || b === undefined) return 0;
    if (a === b) worth += a === "*" ? 2 : 3;
    else if (b === "*") worth += 1;
    else return 0;
  }
  return worth;
}
