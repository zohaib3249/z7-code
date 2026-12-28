/** The `@name` being typed right before the cursor. */
export function mentionAt(text: string, cursor: number): { from: number; query: string } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at === -1 || (at > 0 && !/[\s(["']/.test(before[at - 1]!))) return null;
  const query = before.slice(at + 1);
  return /\s/.test(query) || query.length > 200 ? null : { from: at, query };
}

/** The `/name` being typed right before the cursor. `first` = nothing stands before it. A path is none. */
export function slashAt(text: string, cursor: number): { from: number; query: string; first: boolean } | null {
  const found = /(?:^|\s)\/([\w-]{0,80})$/.exec(text.slice(0, cursor));
  if (!found) return null;
  const from = cursor - found[1]!.length - 1;
  return { from, query: found[1]!, first: text.slice(0, from).trim() === "" };
}

export interface FoundFile {
  path: string;
  folder: boolean;
}
export interface SkillName {
  name: string;
  description: string;
}
/** `run` = done at once, nothing of it stays in the message. Without it, its name is put there and goes along. */
export interface Command {
  name: string;
  about: string;
  run?: () => void;
}

/** Those that fit what is typed: names that begin with it, then names that have it, then what they are for. */
export function fitting<T extends { name: string }>(all: readonly T[], query: string, aboutOf: (t: T) => string): T[] {
  const q = query.toLowerCase();
  const rank = (t: T) => {
    const name = t.name.toLowerCase();
    return name.startsWith(q) ? 0 : name.split(/[-_\s]+/).some((w) => w.startsWith(q)) ? 1 : name.includes(q) ? 2 : q.length > 2 && aboutOf(t).toLowerCase().includes(q) ? 3 : 4;
  };
  return all.map((t) => ({ t, r: rank(t) })).filter((x) => x.r < 4).sort((a, b) => a.r - b.r).map((x) => x.t);
}

/** How a file, or lines of it, are named in a message. */
export function mention(path: string, lines?: { from: number; to: number }): string {
  const range = lines ? `#L${lines.from}${lines.to > lines.from ? `-${lines.to}` : ""}` : "";
  return /[\s"']/.test(path) ? `@"${path}${range}"` : `@${path}${range}`;
}

/** Put it at the cursor, apart from the words around it. */
export function insertMention(text: string, from: number, to: number, words: string): { text: string; cursor: number } {
  const [before, after] = [text.slice(0, from), text.slice(to)];
  const start = before + (before === "" || /\s$/.test(before) ? "" : " ") + words;
  const rest = /^\s/.test(after) ? after : ` ${after}`;
  return { text: start + rest, cursor: start.length + 1 };
}
