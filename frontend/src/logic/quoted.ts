// A message the app writes for the user can quote others: a comment on a pull request, what a check
// said, a place in an artifact. Claude gets those between tags; the user sees a quote.

const QUOTES: Record<string, string> = { place: "", comment: "Comment", log: "What the check said", page: "What the page said", happened: "What happened", ticket: "The ticket", message: "Message" };
export interface Said {
  /** Null = the message's own words. */
  from: string | null;
  text: string;
}

export function readQuotes(text: string): Said[] {
  const parts: Said[] = [];
  let at = 0;
  for (const m of text.matchAll(/^<([a-z]+)>\n([\s\S]*?)\n<\/\1>$/gm)) {
    if (!Object.hasOwn(QUOTES, m[1]!)) continue;
    parts.push({ from: null, text: text.slice(at, m.index) }, { from: QUOTES[m[1]!]!, text: m[2]! });
    at = m.index + m[0].length;
  }
  parts.push({ from: null, text: text.slice(at) });
  return parts.map((p) => ({ ...p, text: p.text.replace(/^\n+|\n+$/g, "") })).filter((p) => p.text.trim() !== "");
}
