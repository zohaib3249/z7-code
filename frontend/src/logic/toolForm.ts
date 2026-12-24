import type { ToolServerFields } from "../../../shared/protocol.ts";

/** The form as text; one line for the program with its words. */
export interface ToolForm {
  name: string;
  about: string;
  kind: "program" | "address";
  line: string;
  url: string;
  /** `kept` = a secret that is in the Keychain and was not typed again. */
  values: { key: number; name: string; value: string; secret: boolean; kept: boolean }[];
  repos: string[] | null;
  agents: string[] | null;
}

const SECRET_NAME = /key|token|secret|passw|auth|credential/i;

export const emptyTool = (): ToolForm => ({ name: "", about: "", kind: "program", line: "", url: "", values: [], repos: null, agents: null });

/** `needs` = values nobody filled in yet. */
export const formOf = (s: ToolServerFields, needs: readonly string[] = []): ToolForm => ({
  name: s.name,
  about: s.about,
  kind: s.kind,
  line: joinWords([s.command, ...s.args].filter((w, i) => i > 0 || w !== "")),
  url: s.url,
  values: s.values.map((v, key) => (needs.includes(v.name) ? { key, name: v.name, value: "", secret: SECRET_NAME.test(v.name), kept: false } : { key, name: v.name, value: v.value ?? "", secret: v.secret, kept: v.secret && v.value === null })),
  repos: s.repos,
  agents: s.agents,
});

/** A quote that is not closed: null. */
export function fieldsOf(f: ToolForm): ToolServerFields | null {
  const words = splitWords(f.line);
  if (words === null) return null;
  const [command = "", ...args] = words;
  return {
    name: f.name,
    about: f.about,
    kind: f.kind,
    command,
    args,
    url: f.url,
    repos: f.repos,
    agents: f.agents,
    values: f.values.filter((v) => v.name.trim() !== "" || v.value !== "").map((v) => ({ name: v.name.trim(), secret: v.secret, value: v.secret && v.kept && v.value === "" ? null : v.value })),
  };
}

/** Words as a terminal reads them: spaces part them, quotes and `\` keep them together. Nothing else has a meaning. */
export function splitWords(line: string): string[] | null {
  const out: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (c === "\\" && quote !== "'" && i + 1 < line.length) word = (word ?? "") + line[(i += 1)];
    else if (quote) {
      if (c === quote) quote = null;
      else word = (word ?? "") + c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else word = (word ?? "") + c;
  }
  if (quote) return null;
  if (word !== null) out.push(word);
  return out;
}

export const joinWords = (words: readonly string[]) => words.map((w) => (/^[^\s"'\\]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)).join(" ");
