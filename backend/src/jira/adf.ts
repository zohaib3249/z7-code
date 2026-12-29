/** Jira's own format for texts (Atlassian Document Format), to markdown and back. */
export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: AdfNode[];
}

const kids = (n: AdfNode): AdfNode[] => (Array.isArray(n.content) ? n.content.filter((c) => typeof c === "object" && c !== null) : []);
const attr = (n: AdfNode, key: string) => (typeof n.attrs?.[key] === "string" ? (n.attrs[key] as string) : "");
/** Jira keeps the file's name in the picture of it. */
const attachment = (n: AdfNode): string => {
  const names = [n, ...kids(n)].map((k) => attr(k, "alt")).filter(Boolean);
  return `(attachment${names.length === 0 ? "" : `: ${names.join(", ")}`})`;
};

function inline(n: AdfNode): string {
  switch (n.type) {
    case "text": {
      let t = n.text ?? "";
      const link = n.marks?.find((m) => m.type === "link")?.attrs?.href;
      const has = (type: string) => n.marks?.some((m) => m.type === type) === true;
      if (has("code")) t = `\`${t}\``;
      else if (t.trim() !== "") {
        const signs = [has("strong") ? "**" : "", has("em") ? "*" : "", has("strike") ? "~~" : ""];
        // Markdown wants the signs right at the words.
        if (signs.some(Boolean)) t = `${/^\s*/.exec(t)![0]}${signs.join("")}${t.trim()}${signs.toReversed().join("")}${/\s*$/.exec(t)![0]}`;
      }
      return typeof link === "string" && link !== t ? `[${t}](${link})` : t;
    }
    case "hardBreak":
      return "\n";
    case "mention":
    case "status":
      return attr(n, "text") || "@someone";
    case "emoji":
      return attr(n, "text") || attr(n, "shortName");
    case "inlineCard":
      return attr(n, "url");
    case "date": {
      const at = new Date(Number(n.attrs?.timestamp));
      return Number.isNaN(at.getTime()) ? "" : at.toISOString().slice(0, 10);
    }
    case "mediaInline":
      return attachment(n);
    default:
      return kids(n).map(inline).join("");
  }
}
const line = (n: AdfNode) => kids(n).map(inline).join("");
const indented = (text: string, by: string) => text.split("\n").join(`\n${by}`);

function block(n: AdfNode): string {
  switch (n.type) {
    case "paragraph":
      return line(n);
    case "heading":
      return `${"#".repeat(Math.min(6, Math.max(1, Number(n.attrs?.level) || 1)))} ${line(n).replaceAll("\n", " ")}`;
    case "bulletList":
      return kids(n).map((i) => `- ${indented(blocks(kids(i), "\n"), "  ")}`).join("\n");
    case "orderedList":
      return kids(n).map((i, at) => `${(Number(n.attrs?.order) || 1) + at}. ${indented(blocks(kids(i), "\n"), "   ")}`).join("\n");
    case "taskList":
      // One inside of another stands beside its items, not in one of them.
      return kids(n).map((i) => (i.type === "taskList" ? `  ${indented(block(i), "  ")}` : `- [${attr(i, "state") === "DONE" ? "x" : " "}] ${indented(line(i), "  ")}`)).join("\n");
    case "decisionList":
      return kids(n).map((i) => `- ${indented(line(i), "  ")}`).join("\n");
    case "expand":
    case "nestedExpand":
      return [attr(n, "title") && `**${attr(n, "title")}**`, blocks(kids(n))].filter(Boolean).join("\n\n");
    case "codeBlock":
      return `\`\`\`${attr(n, "language")}\n${kids(n).map((c) => c.text ?? "").join("")}\n\`\`\``;
    case "blockquote":
    case "panel":
      return `> ${indented(blocks(kids(n)), "> ")}`;
    case "rule":
      return "---";
    case "table":
      return table(n);
    case "mediaSingle":
    case "mediaGroup":
      return attachment(n);
    case "blockCard":
    case "embedCard":
      return attr(n, "url");
    default:
      return n.content === undefined ? inline(n) : blocks(kids(n));
  }
}
/** Without a line under the first row it is no table in markdown. One without a head gets an empty one. */
function table(n: AdfNode): string {
  const rows = kids(n).map((row) => kids(row).map((c) => blocks(kids(c), " ").replaceAll("\n", " ").replaceAll("|", "\\|")));
  if (rows.length === 0) return "";
  const wide = Math.max(1, ...rows.map((r) => r.length));
  const row = (cells: string[]) => `| ${Array.from({ length: wide }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const first = kids(n)[0]!;
  const head = kids(first).length > 0 && kids(first).every((c) => c.type === "tableHeader");
  return [row(head ? rows[0]! : []), `|${" --- |".repeat(wide)}`, ...(head ? rows.slice(1) : rows).map(row)].join("\n");
}
const blocks = (nodes: AdfNode[], between = "\n\n") => nodes.map(block).filter((t) => t !== "").join(between);

export function toMarkdown(doc: unknown): string {
  if (typeof doc === "string") return doc;
  return typeof doc === "object" && doc !== null ? blocks(kids(doc as AdfNode)) : "";
}

/** The accounts named in a text. */
export function mentionsIn(doc: unknown): string[] {
  if (typeof doc !== "object" || doc === null) return [];
  const n = doc as AdfNode;
  return [...(n.type === "mention" && attr(n, "id") ? [attr(n, "id")] : []), ...kids(n).flatMap(mentionsIn)];
}

/** `code`, **bold**, [text](address) and plain addresses. */
function pieces(text: string): AdfNode[] {
  const out: AdfNode[] = [];
  const add = (t: string, marks?: AdfNode["marks"]) => {
    t.split("\n").forEach((l, i) => {
      if (i > 0) out.push({ type: "hardBreak" });
      if (l !== "") out.push({ type: "text", text: l, ...(marks ? { marks } : {}) });
    });
  };
  let at = 0;
  for (const m of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)]*[^\s<>).,;:!?])/g)) {
    add(text.slice(at, m.index));
    if (m[1] !== undefined) add(m[1], [{ type: "code" }]);
    else if (m[2] !== undefined) add(m[2], [{ type: "strong" }]);
    else if (m[3] !== undefined) add(m[3], [{ type: "link", attrs: { href: m[4] } }]);
    else add(m[5]!, [{ type: "link", attrs: { href: m[5] } }]);
    at = m.index + m[0].length;
  }
  add(text.slice(at));
  return out;
}

/** Only what Jira is sure to take: paragraphs, lists of one level and code. Anything else stays as it is written. */
export function toAdf(markdown: string): AdfNode & { version: 1 } {
  type Block = { kind: "bulletList" | "orderedList" | "paragraph"; lines: string[] };
  const content: AdfNode[] = [];
  // "as": closed inside close(), which the type checker can't see.
  let open = null as Block | null;
  const close = () => {
    if (!open) return;
    if (open.kind === "paragraph") content.push({ type: "paragraph", content: pieces(open.lines.join("\n")) });
    else content.push({ type: open.kind, content: open.lines.map((l) => ({ type: "listItem", content: [{ type: "paragraph", content: pieces(l) }] })) });
    open = null;
  };
  const lines = markdown.replace(/\r\n/g, "\n").trim().split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i]!;
    if (/^\s*```/.test(l)) {
      close();
      const end = lines.findIndex((x, at) => at > i && /^\s*```\s*$/.test(x));
      const code = lines.slice(i + 1, end < 0 ? lines.length : end).join("\n");
      content.push({ type: "codeBlock", content: code === "" ? [] : [{ type: "text", text: code }] });
      if (end < 0) break;
      i = end;
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(l)?.[1];
    const number = /^\s*\d+[.)]\s+(.+)$/.exec(l)?.[1];
    const kind = bullet !== undefined ? "bulletList" : number !== undefined ? "orderedList" : "paragraph";
    if (l.trim() === "") {
      close();
      continue;
    }
    if (open?.kind !== kind) close();
    open ??= { kind, lines: [] };
    open.lines.push(bullet ?? number ?? l);
  }
  close();
  return { version: 1, type: "doc", content };
}
