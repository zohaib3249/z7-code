import type { PreviewOffer } from "../../../shared/work.ts";
import { type Picked } from "../../../shared/pageComment.ts";

/** What the page in the preview tells, see backend/src/preview/page.js. Every word of it is only text. */
export type FromPage =
  /** `first` = a page that just came. */
  | { what: "here"; path: string; first: boolean }
  /** `error` = something broke, `console` = the page only wrote it down. */
  | { what: "error" | "console"; text: string }
  /** A server the page asked, and got nothing from. */
  | { what: "silent"; text: string } | ({ what: "picked" } & Picked) | { what: "picking" | "left" | "escape" } | { what: "outside"; url: string };

export function readFromPage(data: unknown): FromPage | null {
  const m = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (m.from !== "z7-preview") return null;
  const text = (key: string, max: number) => (typeof m[key] === "string" ? (m[key] as string).slice(0, max) : "");
  switch (m.what) {
    case "here":
      return text("path", 1000).startsWith("/") ? { what: "here", path: text("path", 1000), first: m.first === true } : null;
    case "error":
    case "console":
    case "silent":
      return text("text", 1000).trim() === "" ? null : { what: m.what, text: text("text", 1000) };
    case "picked":
      return text("name", 200).trim() === "" ? null : { what: "picked", name: text("name", 200), about: text("about", 1800) };
    case "picking":
    case "left":
    case "escape":
      return { what: m.what };
    case "outside":
      return /^https?:\/\//i.test(text("url", 2000)) ? { what: "outside", url: text("url", 2000) } : null;
    default:
      return null;
  }
}

/** What the user typed as an address, as one of this page. Null = it leads somewhere else. */
export function pageAddress(typed: string): string | null {
  const text = typed.trim();
  const local = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?(\/.*)?$/i.exec(text);
  if (local) return local[1] ?? "/";
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("//")) return null;
  return text.startsWith("/") ? text : `/${text}`;
}

/** The port in what the user typed as a port or an address on this computer; null = empty. Everything else leads out and is refused. */
export function portOf(typed: string): { port: number | null } | { problem: string } {
  const text = typed.trim();
  if (text === "") return { port: null };
  const at = /^(?:(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):)?(\d{1,5})(?:\/.*)?$/i.exec(text);
  const port = Number(at?.[1]);
  return port > 0 && port < 65536 ? { port } : { problem: "Write a port of this computer, like 3000 or localhost:3000. Pages on other computers are not shown here." };
}

/** What can still be started next to these: each by itself, and not another way to start one of them. */
export function beside(offers: readonly PreviewOffer[], here: readonly { name: string; folder: string }[]): PreviewOffer[] {
  return offers.filter((o) => {
    const [p, second] = o.programs;
    if (!p || second) return false;
    return !here.some((h) => h.folder === p.folder && (o.kind === "app" || h.name === p.name));
  });
}

/** The line that says what went wrong, out of all a program wrote. */
export function errorIn(lines: readonly string[]): string | null {
  const own = lines.filter((l) => !/^\s*(at |npm |\$ )/.test(l) && !/ELIFECYCLE/.test(l));
  const line = own.findLast((l) => /^\s*(Uncaught )?([\w.]*(Error|Exception))( \[\w+\])?: \S/.test(l)) ?? own.findLast((l) => /\berror\b|not found|cannot find|EADDRINUSE|permission denied/i.test(l));
  return line === undefined ? null : line.trim().slice(0, 400);
}
