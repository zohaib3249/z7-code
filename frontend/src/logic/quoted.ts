// A message the app writes for the user can quote others: a comment on a pull request, what a check
// said, a place in an artifact. Claude gets those between tags; the user sees a quote.

const QUOTES: Record<string, string> = { place: "", comment: "Comment", log: "What the check said", page: "What the page said", happened: "What happened", ticket: "The ticket", message: "Message", terminal: "From the terminal" };
/** For the agent only: the user sees on the page what it is about. */
const UNSEEN = "about";

/** What is asked beside a page of the app. */
export const askedBeside = (words: string, terminal: string | null, about: string | null): string =>
  [words.trim(), terminal === null ? null : tagged("terminal", terminal), about === null ? null : tagged(UNSEEN, about)].filter((p) => p !== null).join("\n\n");
const tagged = (tag: string, text: string) => `<${tag}>\n${text.replaceAll(`</${tag}>`, `< /${tag}>`)}\n</${tag}>`;

export interface Said {
  /** Null = the message's own words. */
  from: string | null;
  text: string;
}

export function readQuotes(text: string): Said[] {
  const parts: Said[] = [];
  let at = 0;
  for (const m of text.matchAll(/^<([a-z]+)>\n([\s\S]*?)\n<\/\1>$/gm)) {
    if (!Object.hasOwn(QUOTES, m[1]!) && m[1] !== UNSEEN) continue;
    parts.push({ from: null, text: text.slice(at, m.index) });
    if (m[1] !== UNSEEN) parts.push({ from: QUOTES[m[1]!]!, text: m[2]! });
    at = m.index + m[0].length;
  }
  parts.push({ from: null, text: text.slice(at) });
  return parts.map((p) => ({ ...p, text: p.text.replace(/^\n+|\n+$/g, "") })).filter((p) => p.text.trim() !== "");
}
