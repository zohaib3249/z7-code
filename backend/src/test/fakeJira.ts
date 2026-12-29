// A small Jira on this computer: the parts of its web service (version 3) that the app uses.
// By hand: `node src/test/fakeJira.ts 4777`, then connect to http://localhost:4777 with me@acme.test and the token good-token.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

export const ME = { accountId: "me-1", displayName: "Abdullah K", accountType: "atlassian" };
export const PRIYA = { accountId: "priya-1", displayName: "Priya S", accountType: "atlassian" };
export const GOOD = { email: "me@acme.test", token: "good-token" };

export interface FakeComment {
  id: string;
  author: typeof ME;
  body: unknown;
  created: string;
  updated: string;
}
export interface FakeTicket {
  key: string;
  summary: string;
  status: "To Do" | "In Progress" | "Done";
  labels: string[];
  updated: string;
  due?: string;
  assignee: typeof ME | null;
  reporter: typeof ME;
  description: unknown;
  comments: FakeComment[];
  files: FakeFile[];
}
export interface FakeFile {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
  /** A number = this answer instead of the bytes; a text = sent to that address. */
  bytes: Buffer | number | string;
}
export const words = (text: string, mention?: typeof ME) => ({ version: 1, type: "doc", content: [{ type: "paragraph", content: [...(mention ? [{ type: "mention", attrs: { id: mention.accountId, text: `@${mention.displayName}` } }, { type: "text", text: " " }] : []), { type: "text", text }] }] });

const STATUS_ID = { "To Do": "1", "In Progress": "3", Done: "5" };
const CATEGORY = { "To Do": "new", "In Progress": "indeterminate", Done: "done" };

export class FakeJira {
  readonly tickets: FakeTicket[] = [];
  readonly asked: { method: string; path: string; body: any }[] = [];
  /** What the next requests get instead of an answer. `written` = done, but the line breaks. */
  next: (number | "written" | "html" | { redirect: string })[] = [];
  tokenWorks = true;
  /** Every request for a file: where, and if the sign-in came with it. */
  readonly fetched: { id: string; signedIn: boolean }[] = [];
  /** Null = this Jira has none. */
  boards: { id: number; name: string; /** Numbers of its tickets; without them all are on it. */ has?: string[] }[] | null = [{ id: 7, name: "App board" }];
  /** Takes changes from a terminal, see the end of this file. */
  byHand = false;
  private hand(what: string, { key, text, mention, ...patch }: any): void {
    if (what === "token") this.tokenWorks = patch.works;
    else if (what === "boards") this.boards = patch.boards;
    else if (what === "say") this.say(key, PRIYA, words(text, mention ? ME : undefined));
    else if (what === "add") this.add({ key, description: words(text ?? ""), ...patch });
    else Object.assign(this.tickets.find((t) => t.key === key)!, patch, { updated: new Date().toISOString() });
  }
  private readonly server = createServer((req, res) => {
    const got: Buffer[] = [];
    req.on("data", (d) => got.push(d));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const path = url.pathname.replace("/rest/api/3/", "").replace("/rest/agile/1.0/", "agile/");
      const all = Buffer.concat(got);
      const text = all.toString("latin1");
      const form = /^multipart\/form-data; boundary=(.+)$/.exec(req.headers["content-type"] ?? "")?.[1];
      const [, filename = "", bytes = ""] = (form && /filename="([^"]*)"[^]*?\r\n\r\n([^]*?)\r\n--/.exec(text)) || [];
      const body = form ? { filename, bytes: Buffer.from(bytes, "latin1"), token: req.headers["x-atlassian-token"] } : text === "" ? null : JSON.parse(all.toString("utf8"));
      if (this.byHand && path.startsWith("/test/")) {
        this.hand(path.slice("/test/".length), body);
        return void res.writeHead(204).end();
      }
      this.asked.push({ method: req.method!, path, body });
      const send = (code: number, value?: unknown, headers = {}) => res.writeHead(code, { "content-type": "application/json", ...headers }).end(value === undefined ? "" : JSON.stringify(value));
      const odd = this.next.shift();
      if (typeof odd === "number") return send(odd, {}, odd === 429 ? { "retry-after": "0" } : {});
      if (odd === "html") return res.writeHead(200, { "content-type": "text/html" }).end("<html>");
      if (typeof odd === "object") return send(302, undefined, { location: odd.redirect });
      if (!this.tokenWorks || req.headers.authorization !== `Basic ${Buffer.from(`${GOOD.email}:${GOOD.token}`).toString("base64")}`) return send(401);
      const file = /^attachment\/content\/(\d+)$/.exec(path)?.[1];
      if (file) {
        this.fetched.push({ id: file, signedIn: true });
        const { bytes, mimeType } = this.tickets.flatMap((t) => t.files).find((f) => f.id === file)!;
        if (typeof bytes === "number") return send(bytes);
        if (typeof bytes === "string") return send(303, undefined, { location: bytes });
        return void res.writeHead(200, { "content-type": mimeType }).end(bytes);
      }
      const [code, value] = this.answer(req.method!, path, body, url.searchParams);
      if (odd === "written") return void res.destroy();
      send(code, value);
    });
  });

  async start(port = 0): Promise<string> {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  add(patch: Partial<FakeTicket> & { key: string }): FakeTicket {
    const t: FakeTicket = { summary: "A ticket", status: "To Do", labels: [], updated: new Date().toISOString(), assignee: ME, reporter: PRIYA, description: words("What to do"), comments: [], files: [], ...patch };
    this.tickets.push(t);
    return t;
  }
  say(key: string, author: typeof ME, body: unknown): FakeComment {
    const t = this.tickets.find((x) => x.key === key)!;
    const at = new Date().toISOString();
    const c = { id: String(10_000 + this.tickets.reduce((n, x) => n + x.comments.length, 0)), author, body, created: at, updated: at };
    t.comments.push(c);
    t.updated = at;
    return c;
  }

  /** `size` = what Jira says about it, which can be wrong. */
  attach(key: string, filename: string, bytes: FakeFile["bytes"], more: Partial<FakeFile> = {}): FakeFile {
    const t = this.tickets.find((x) => x.key === key)!;
    const f = { id: String(500 + this.tickets.reduce((n, x) => n + x.files.length, 0)), filename, mimeType: "application/octet-stream", size: Buffer.isBuffer(bytes) ? bytes.length : 10, created: new Date(Date.now() + t.files.length).toISOString(), bytes, ...more };
    t.files.push(f);
    t.updated = new Date(Date.parse(t.updated) + 1).toISOString();
    return f;
  }

  private answer(method: string, path: string, body: any, query: URLSearchParams): [number, unknown?] {
    if (path === "myself") return [200, ME];
    if (path === "agile/board") return this.boards === null ? [404, { errorMessages: ["No boards here"] }] : [200, { values: this.boards.map(({ id, name }) => ({ id, name, type: "kanban", location: { projectName: "App" } })), isLast: true }];
    const board = /^agile\/board\/(\d+)\/(\w+)$/.exec(path);
    if (board) {
      const here = this.boards?.find((b) => b.id === Number(board[1]));
      if (!here) return [404, { errorMessages: ["The board does not exist"] }];
      if (board[2] === "configuration") return [200, { type: "kanban", columnConfig: { columns: [{ name: "Next", statuses: [{ id: "1" }] }, { name: "Doing", statuses: [{ id: "3" }] }, { name: "Shipped", statuses: [{ id: "5" }] }] } }];
      const jql = query.get("jql")!;
      const named = /key in \(([^)]*)\)/.exec(jql)?.[1]?.split(", ") ?? [];
      if (named.some((k) => !this.tickets.some((t) => t.key === k))) return [400, { errorMessages: ["An issue with this key does not exist."] }];
      const cards = this.tickets.filter((t) => (here.has?.includes(t.key) ?? true) && (!jql.includes("currentUser()") || t.assignee?.accountId === ME.accountId || named.includes(t.key)) && (!jql.startsWith("statusCategory != Done AND") || t.status !== "Done"));
      const at = Number(query.get("startAt"));
      return [200, { total: cards.length, startAt: at, issues: cards.slice(at, at + 2).map((t) => this.issue(t)) }];
    }
    if (path === "search/jql" && body.jql.includes("summary ~")) {
      const asked = [...body.jql.matchAll(/summary ~ "([^"]+)\*"/g)].map((m: string[]) => m[1]!.toLowerCase());
      return [200, { issues: this.tickets.filter((t) => asked.every((w) => t.summary.toLowerCase().split(/\W+/).some((x) => x.startsWith(w)))).map((t) => this.issue(t)), isLast: true }];
    }
    if (path === "search/jql") {
      const minutes = /updated >= "-(\d+)m"/.exec(body.jql)?.[1];
      const mine = (t: FakeTicket) => t.assignee?.accountId === ME.accountId;
      const named = (t: FakeTicket) => JSON.stringify([t.description, t.comments.map((c) => c.body)]).includes(ME.accountId);
      const only = body.jql.startsWith("(comment ~");
      const found = this.tickets.filter((t) => (minutes === undefined ? mine(t) && (t.status !== "Done" || body.jql.includes(" OR updated")) : Date.parse(t.updated) >= Date.now() - Number(minutes) * 60_000 && (!only || named(t)))).sort((a, b) => (a.updated < b.updated ? 1 : -1));
      const from = Number(body.nextPageToken ?? 0);
      const to = from + Math.min(2, body.maxResults);
      return [200, { issues: found.slice(from, to).map((t) => this.issue(t)), ...(to < found.length ? { nextPageToken: String(to) } : { isLast: true }) }];
    }
    const [, key, part] = /^issue\/([^/]+)(?:\/(.+))?$/.exec(path) ?? [];
    const t = this.tickets.find((x) => x.key === key);
    if (!t) return [404, { errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} }];
    if (part === undefined) return [200, this.issue(t)];
    if (part === "comment" && method === "GET") return [200, { total: t.comments.length, comments: [...t.comments].reverse().slice(Number(query.get("startAt") ?? 0)).slice(0, Number(query.get("maxResults") ?? 50)) }];
    if (part === "comment") return [201, this.say(key!, ME, body.body)];
    if (part === "attachments" && body.token !== "no-check") return [403];
    if (part === "attachments") return [200, [{ id: this.attach(key!, body.filename, body.bytes).id }]];
    const states = ["To Do", "In Progress", "Done"] as const;
    if (part === "transitions" && method === "GET") return [200, { transitions: states.flatMap((s, i) => (s === t.status ? [] : [{ id: String(i), name: `Go to ${s}`, to: { id: STATUS_ID[s], name: s } }])) }];
    if (part === "transitions") {
      const to = states[Number(body.transition.id)];
      if (!to || to === t.status) return [400, { errorMessages: ["This step is not possible now."] }];
      t.status = to;
      return [204];
    }
    return [404];
  }

  private issue(t: FakeTicket) {
    return { key: t.key, fields: { summary: t.summary, issuetype: { name: "Task" }, status: { id: STATUS_ID[t.status], name: t.status, statusCategory: { key: CATEGORY[t.status] } }, labels: t.labels, updated: t.updated, assignee: t.assignee, reporter: t.reporter, description: t.description, duedate: t.due ?? null, attachment: t.files.map(({ bytes: _, ...f }) => f) } };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const jira = new FakeJira();
  jira.add({ key: "APP-133", summary: "Fix tweet total showing 0", status: "In Progress", labels: ["backend"] });
  jira.add({ key: "APP-121", summary: "Weekly sentiment view", labels: ["frontend"] });
  jira.say("APP-121", PRIYA, words("can the weekly view also show the previous week?", ME));
  // POST /test/say {key, text, mention} = Priya writes. /test/add {key, summary, text, due}. /test/set {key, status, assignee}. /test/boards {boards: [{id, name, has}]} or null. /test/token {works: false} = signed out.
  jira.byHand = true;
  // One ticket is on two boards, APP-121 on none.
  jira.boards = [{ id: 7, name: "Web team", has: ["APP-133", "APP-139", "APP-140", "APP-142"] }, { id: 8, name: "Bugs", has: ["APP-141", "APP-140"] }, { id: 9, name: "Rewards", has: ["APP-142"] }];
  console.log(`Jira for trying things: ${await jira.start(Number(process.argv[2] ?? 4777))}`);
}
