import { readText } from "../skills/files.ts";

export interface PageLine {
  holds: string;
  /** "you read points or totals". */
  when: string;
}

/** What `index.md` of a repo says about its other pages: rows like `| [ledger.md](ledger.md) | holds | read it when |`. */
export function readPageList(path: string): Map<string, PageLine> {
  const out = new Map<string, PageLine>();
  let text: string | null;
  try {
    text = readText(path);
  } catch {
    return out; // the page itself says why it can't be used
  }
  for (const line of (text ?? "").split("\n")) {
    const cells = line.trim().match(/^\|(.+)\|$/)?.[1]?.split(/(?<!\\)\|/).map((c) => c.replaceAll("\\|", "|").trim());
    const file = /^\[[^\]]*\]\((?:\.\/)?([^)/#]+\.md)\)$/.exec(cells?.[0] ?? "")?.[1];
    if (file && cells![1] && !out.has(file)) out.set(file, { holds: plain(cells![1]), when: plain(cells![2] ?? "") });
  }
  return out;
}

/** Links and marks are noise in one line. */
const plain = (cell: string) => cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").slice(0, 200);
