import type { DatabaseSync } from "node:sqlite";
import { type AutomationStore, pullKey, ticketKey, type WatchEvent } from "../automations/store.ts";
import type { WatchedEvent } from "../automations/types.ts";
import type { Reviews } from "../automations/reviews.ts";
import type { Watcher } from "../automations/watcher.ts";
import type { Jira } from "../jira/jira.ts";
import type { Changes } from "../lib/changes.ts";
import type { Decisions } from "./decisions.ts";
import type { DecisionRow, FeedMark, FeedRow, FeedView } from "./types.ts";

const MOST = 300;
const DAYS = 90;
const LONG = 280;
/** Everybody pushes and labels all day. */
const NOISE = ["label", "commits"];

interface Mark {
  seen: string;
  archived: string | null;
}
type Row = Record<string, string | null>;

/** Everything that is about the user, one line for each thing, and what they put away. */
export class Feed {
  private readonly deps: { db: DatabaseSync; store: AutomationStore; decisions: Decisions; reviews: Pick<Reviews, "list">; jira: Pick<Jira, "view">; watcher: Pick<Watcher, "readAt" | "reading">; changes: Changes };
  constructor(deps: Feed["deps"]) {
    this.deps = deps;
  }

  view(): FeedView {
    return { rows: this.rows(), readAt: this.deps.watcher.readAt, reading: this.deps.watcher.reading };
  }

  /** How many things only the user can do, without what they put away. */
  waiting(): number {
    return this.rows().filter((r) => r.needs && !r.archived).length;
  }

  mark(keys: readonly string[], how: FeedMark): void {
    const { db, changes } = this.deps;
    const now = new Date().toISOString();
    const [column, value] = how === "seen" ? ["seen_at", now] : how === "unseen" ? ["seen_at", ""] : ["archived_at", how === "archive" ? now : null];
    const set = db.prepare(`INSERT INTO inbox_marks (key, ${column}) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET ${column} = excluded.${column}`);
    // Put away is also looked at.
    const seen = db.prepare("UPDATE inbox_marks SET seen_at = ? WHERE key = ?");
    for (const key of keys) if (key !== "*") {
      set.run(key, value!);
      if (how === "archive") seen.run(now, key);
    }
    changes.tell("inbox");
  }

  /** What was said where the app has no page of its own for it. Oldest first. */
  about(key: string): WatchedEvent[] {
    return this.deps.store.eventsOf(key).map((e) => ({ key: e.key, who: e.data.mine ? "You" : e.who, text: e.text, at: e.at, tone: e.kind === "comment" ? "person" : "quiet", url: e.data.url ?? null }));
  }

  private rows(): FeedRow[] {
    const { db, store, decisions, reviews, jira } = this.deps;
    const since = new Date(Date.now() - DAYS * 24 * 3600_000).toISOString();
    const marks = new Map((db.prepare("SELECT * FROM inbox_marks").all() as Row[]).map((r) => [r.key!, { seen: r.seen_at, archived: r.archived_at }]));
    const start = marks.get("*")?.seen ?? "";
    const markOf = (key: string): Mark => ({ seen: marks.get(key)?.seen ?? start, archived: marks.get(key)?.archived ?? null });

    const events = new Map<string, WatchEvent[]>();
    for (const e of store.eventsFrom(since, NOISE)) {
      // What programs write belongs to the page of the thing, unless it names the user.
      if (e.data.bot && !e.data.mentionsMe && !e.data.named) continue;
      const list = events.get(e.subject);
      if (list) list.push(e);
      else events.set(e.subject, [e]);
    }
    const noJira = jira.view().state === "none";
    const open = new Map<string, DecisionRow>();
    const rows: FeedRow[] = [];
    for (const d of decisions.listOpen()) {
      const subject = subjectOf(d);
      if (subject !== null && !open.has(subject)) open.set(subject, d);
      else rows.push(asked(`decision:${d.id}`, d, markOf(`decision:${d.id}`)));
    }
    const { asked: toReview, others } = reviews.list();
    const wait = new Map([...toReview, ...others].filter((r) => r.state === "new" || r.state === "failed").map((r) => [r.key, r]));

    for (const key of new Set([...open.keys(), ...wait.keys(), ...events.keys()])) {
      if (noJira && key.startsWith("ticket:") && !open.has(key)) continue;
      const place = this.placeOf(key);
      const d = open.get(key);
      const r = wait.get(key);
      if (!place && !d && !r) continue;
      const mark = markOf(key);
      const all = events.get(key) ?? [];
      const said = all.filter((e) => !e.data.mine);
      const mine = all.find((e) => e.data.mine)?.at ?? "";
      const fresh = said.filter((e) => (!e.old || e.data.fresh) && e.seenAt > mark.seen && e.at > mine);
      const named = (e: WatchEvent) => e.data.mentionsMe === true || e.data.named === true;
      // Newest first in both. Being named is what they want to read, also when more was said after it.
      const e = fresh.find(named) ?? said[0];
      if (!e && !d && !r) continue;
      const came = [...said.map((x) => x.seenAt), d?.createdAt ?? ""].sort().at(-1)!;
      const needs = d !== undefined || r !== undefined;
      rows.push({
        key,
        from: key.startsWith("ticket:") ? "jira" : "github",
        title: place?.title ?? r?.title ?? titleOf(d!),
        place: place?.place ?? (r ? `${r.ref.name} ${r.ref.number}` : ""),
        who: d ? null : (e?.who ?? r?.author ?? null),
        text: short(d ? d.title : (e?.text ?? "Asked for your review")),
        at: [...(e ? [e.at] : []), ...(d ? [d.createdAt] : []), ...(!e && r ? [r.updatedAt] : [])].sort().at(-1)!,
        named: said.some(named),
        needs,
        decisionId: d?.id ?? null,
        watched: place?.watched ?? true,
        url: place?.url ?? r?.url ?? null,
        unread: fresh.length > 0 || (d !== undefined && d.createdAt > mark.seen),
        archived: mark.archived !== null && mark.archived >= came,
      });
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MOST);
  }

  private placeOf(key: string): { title: string; place: string; url: string | null; watched: boolean } | null {
    const w = this.deps.store.watched(key);
    if (w) return { title: w.title, place: w.kind === "pull" ? `${w.name} ${w.number}` : w.key, url: w.url, watched: true };
    const r = this.deps.db.prepare("SELECT * FROM inbox_about WHERE key = ?").get(key) as Row | undefined;
    return r ? { title: r.title!, place: r.place!, url: r.url!, watched: false } : null;
  }
}

/** The ticket or pull request a question is about. Null = it belongs to a chat. */
function subjectOf(d: DecisionRow): string | null {
  if (d.kind === "review") return pullKey(d.details.ref);
  if (d.kind === "ticket") return ticketKey(d.details.key);
  const start = d.key.split("|")[0]!;
  return d.key.includes("|") && /^(pull|ticket):/.test(start) ? start : null;
}

const titleOf = (d: DecisionRow) => (d.kind === "review" || d.kind === "ticket" ? d.details.title : d.kind === "reply" ? d.details.about : d.title);
const short = (text: string) => (text.length > LONG ? `${text.slice(0, LONG).trimEnd()}…` : text);

function asked(key: string, d: DecisionRow, mark: Mark): FeedRow {
  return {
    key,
    from: "agent",
    title: d.title,
    place: [d.repo, d.chat].filter(Boolean).join(", ") || "Automations",
    who: null,
    text: "",
    at: d.createdAt,
    named: false,
    needs: true,
    decisionId: d.id,
    watched: false,
    url: null,
    unread: d.createdAt > mark.seen,
    archived: mark.archived !== null && mark.archived >= d.createdAt,
  };
}
