import type { ToolCall } from "../providers/types.ts";
import { CODE_MAP } from "./tool.ts";

/** So many searches for names later it is said again, unless the map was asked since. */
const AGAIN_AFTER = 6;
const MOST_KEPT = 500;
/** Files the map has no names of. */
const NO_CODE = /\.(md|mdx|txt|json|ya?ml|toml|ini|env|lock|csv|sql|html?|css|scss|less|svg|xml|po|arb|sh|log)\b/i;
const DEFINED = /\b(?:def|class|function|func|fn|const|interface|type|enum|struct|trait)(?:\s|\\s[+*]?)+(\w{3,})/;

/** The name of a piece of code a search is for, or null when it looks for other text. */
export function nameIn(pattern: string): string | null {
  const defined = DEFINED.exec(pattern)?.[1];
  if (defined) return defined;
  const parts = pattern.replace(/\\b|\(\?i\)/g, "").split("|").map((p) => p.replace(/^[\^(]+|\\?[()\s]+$/g, "").replaceAll("\\.", "."));
  const isName = (p: string) => /^[A-Za-z_]\w*(\.\w+)*$/.test(p) && (/[a-z][A-Z]/.test(p) || /[a-z]\w*_\w*[a-z]/.test(p));
  return parts.every(isName) ? parts[0]! : null;
}

/** Told beside a text search for something the code map knows better, to each agent by itself. */
export class MapNudge {
  private readonly searches = new Map<string, number>();

  /** `folder` = where the chat works. */
  note(threadId: string, folder: string, { tool, input, helperId = "" }: Pick<ToolCall, "tool" | "input" | "helperId">): string | null {
    const who = `${threadId}\n${helperId}`;
    if (tool === CODE_MAP) {
      // It knows the map: from now on only after several searches in a row.
      this.keep(who, 1);
      return null;
    }
    if (tool !== "Grep" || typeof input.pattern !== "string") return null;
    const path = typeof input.path === "string" ? input.path : "";
    // In one file it is the right tool.
    if (/\.\w+$/.test(path) || NO_CODE.test(`${String(input.glob ?? "")} .${String(input.type ?? "")}`)) return null;
    const name = nameIn(input.pattern);
    if (name === null) return null;
    const n = this.searches.get(who) ?? 0;
    this.keep(who, n + 1);
    if (n % AGAIN_AFTER !== 0) return null;
    const repo = path.startsWith("/") && path !== folder && !path.startsWith(`${folder}/`) ? `, repo ${JSON.stringify(path)}` : "";
    return `${name} is a name in the code, and the code map knows those: ${CODE_MAP} with do "show", name ${JSON.stringify(name)}${repo} says where it is and who uses it, "code" gives its code, "uses" every place, and "find" looks by meaning. Ask it for the next ones; keep Grep for text that is no name.`;
  }

  private keep(who: string, n: number): void {
    this.searches.delete(who);
    this.searches.set(who, n);
    if (this.searches.size > MOST_KEPT) this.searches.delete(this.searches.keys().next().value!);
  }
}
