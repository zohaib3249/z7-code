import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { Changes } from "../../lib/changes.ts";
import { AppError } from "../../lib/errors.ts";
import { KEPT_IN, type Secrets } from "../../lib/keychain.ts";
import type { SettingsStore } from "../../settings/store.ts";
import { readText, secretLine } from "../../skills/files.ts";
import { listTools, ToolServerError, type Connection } from "./client.ts";
import type { SessionTool, ToolCalls, ToolServer, ToolServerFields, ToolServerList, ToolTest, ToolValue } from "./types.ts";

const NAME = /^[a-z][a-z0-9_-]{0,47}$/;
/** Ours, and what Claude Code brings itself. */
const TAKEN = new Set(["z7", "jira", "user", "ide", "claude-in-chrome"]);
const MAX_ABOUT = 400;

interface Row {
  id: string;
  name: string;
  is_on: number;
  fields_json: string;
  tested_json: string | null;
  updated_at: string;
  plugin: string | null;
}
type Stored = Omit<ToolServerFields, "name">;

const bad = (message: string) => new AppError("bad_request", message);
const gone = () => new AppError("not_found", "This tool is not there any more. It may have been removed in another tab.");
const secretName = (id: string, value: string) => `tool:${id}:${value}`;

/** Tools from other programs and web services (MCP servers) that the user gives to agents. */
export class ToolServers {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  private readonly settings: SettingsStore;
  private readonly changes: Changes;
  /** One at a time, so a secret and its row never come from two saves. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(db: DatabaseSync, secrets: Secrets, settings: SettingsStore, changes: Changes) {
    this.db = db;
    this.secrets = secrets;
    this.settings = settings;
    this.changes = changes;
  }

  list(): Omit<ToolServerList, "needs"> {
    const servers = this.rows().map((r) => this.serverOf(r));
    const notSetUp = Object.entries(this.teamList()).flatMap(([name, about]) => (servers.some((s) => s.name === name) ? [] : [{ name, about }]));
    return { servers, notSetUp };
  }

  save(id: string | null, given: unknown): Promise<ToolServer> {
    return this.inTurn(async () => {
      const fields = checkFields(given);
      const before = id === null ? null : this.get(id);
      const same = this.rows().find((r) => r.name === fields.name && r.id !== id);
      if (same) throw new AppError("conflict", `There is already a tool called ${fields.name}. Pick another name.`);
      const key = id ?? randomUUID();
      const waited = id !== null && (await this.missing(id)).length > 0;
      for (const v of fields.values) {
        if (!v.secret) continue;
        if (v.value !== null) await this.secrets.set(secretName(key, v.name), v.value);
        else if (!before?.values.some((b) => b.secret && b.name === v.name) || (await this.secrets.get(secretName(key, v.name))) === null) throw bad(`Fill in ${v.name}.`);
      }
      const { name, ...rest } = fields;
      const stored: Stored = { ...rest, values: rest.values.map((v) => (v.secret ? { ...v, value: null } : v)) };
      this.db
        .prepare("INSERT INTO tool_servers (id, name, is_on, fields_json, updated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, fields_json = excluded.fields_json, tested_json = NULL, updated_at = excluded.updated_at")
        .run(key, name, JSON.stringify(stored), stamp());
      // It was off only because of what is filled in now.
      if (waited) this.db.prepare("UPDATE tool_servers SET is_on = 1 WHERE id = ?").run(key);
      for (const old of before?.values ?? []) if (old.secret && !fields.values.some((v) => v.secret && v.name === old.name)) await this.secrets.remove(secretName(key, old.name));
      this.changes.tell("tools");
      return this.get(key);
    });
  }

  /** As it stands in the instructions of a plugin or tool. With values still open it is off. */
  add(given: unknown, plugin: string | null): Promise<{ server: ToolServer; missing: string[] }> {
    return this.inTurn(async () => {
      const { name, ...rest } = checkFields(given);
      if (this.rows().some((r) => r.name === name)) throw new AppError("conflict", `There is already a tool called ${name}. Pick another name.`);
      const id = randomUUID();
      const missing = rest.values.flatMap((v) => (v.secret && v.value === null ? [v.name] : []));
      for (const v of rest.values) if (v.secret && v.value !== null) await this.secrets.set(secretName(id, v.name), v.value);
      const stored: Stored = { ...rest, values: rest.values.map((v) => (v.secret ? { ...v, value: null } : v)) };
      this.db.prepare("INSERT INTO tool_servers (id, name, is_on, fields_json, updated_at, plugin) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, missing.length === 0 ? 1 : 0, JSON.stringify(stored), stamp(), plugin);
      this.changes.tell("tools");
      return { server: this.get(id), missing };
    });
  }

  /** Before it is turned on: values that nobody filled in. */
  async missing(id: string): Promise<string[]> {
    const open = await Promise.all(this.get(id).values.map(async (v) => (v.secret && (await this.secrets.get(secretName(id, v.name))) === null ? [v.name] : [])));
    return open.flat();
  }

  /** Only those that are off can wait for something. */
  async needs(): Promise<ToolServerList["needs"]> {
    const out: ToolServerList["needs"] = {};
    for (const s of this.list().servers) {
      if (s.on || !s.values.some((v) => v.secret)) continue;
      // It can be removed in the meantime.
      const missing = await this.missing(s.id).catch(() => []);
      if (missing.length > 0) out[s.id] = missing;
    }
    return out;
  }

  turn(id: string, on: boolean): ToolServer {
    if (Number(this.db.prepare("UPDATE tool_servers SET is_on = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, stamp(), id).changes) === 0) throw gone();
    this.changes.tell("tools");
    return this.get(id);
  }

  remove(id: string): Promise<void> {
    return this.inTurn(async () => {
      const row = this.rows().find((r) => r.id === id);
      if (!row) return;
      for (const v of this.serverOf(row).values) if (v.secret) await this.secrets.remove(secretName(id, v.name));
      this.db.prepare("DELETE FROM tool_servers WHERE id = ?").run(id);
      this.changes.tell("tools");
    });
  }

  /** Really start or call it, and keep what came out. */
  async test(id: string): Promise<ToolServer> {
    const { updated_at } = this.row(id);
    let result: Omit<ToolTest, "at">;
    try {
      const tools = await listTools(await this.connection(id));
      result = { ok: true, message: tools.length === 0 ? "It works, but it has no tools." : `It works. ${tools.length} ${tools.length === 1 ? "tool" : "tools"}.`, tools };
    } catch (err) {
      if (!(err instanceof ToolServerError || err instanceof AppError)) console.error("a tool server could not be tested", err);
      result = { ok: false, message: err instanceof ToolServerError || err instanceof AppError ? err.message : "It could not be tried. Try again.", tools: [] };
    }
    this.keep(id, result, updated_at);
    return this.get(id);
  }

  /** It did not work in a chat. */
  failed(id: string, message: string): void {
    this.keep(id, { ok: false, message, tools: [] });
  }

  /** How it went in the chats. */
  calls(id: string): ToolCalls {
    // Every tool call is kept with its tool first. A name can hold "_", which stands for any letter in LIKE.
    const start = `{"tool":"mcp__${this.get(id).name}__`;
    const from = "FROM items i JOIN threads t ON t.id = i.thread_id WHERE i.type = 'tool_call' AND substr(i.payload_json, 1, ?) = ?";
    const rows = this.db.prepare(`SELECT i.id, i.thread_id, t.title, i.status, i.created_at, json_extract(i.payload_json, '$.tool') AS tool, CASE WHEN i.status = 'failed' THEN substr(json_extract(i.payload_json, '$.output'), 1, 600) END AS said ${from} ORDER BY i.created_at DESC LIMIT 20`).all(start.length, start) as { id: string; thread_id: string; title: string | null; status: string; created_at: string; tool: string; said: string | null }[];
    const counts = this.db.prepare(`SELECT i.status, count(*) AS n ${from} GROUP BY i.status`).all(start.length, start) as { status: string; n: number }[];
    const count = (status: string) => counts.find((c) => c.status === status)?.n ?? 0;
    return {
      calls: rows.map((r) => ({
        id: r.id,
        threadId: r.thread_id,
        chat: r.title || "A chat without a title",
        tool: r.tool.split("__").slice(2).join("__"),
        state: r.status === "completed" ? "worked" : r.status === "failed" ? "failed" : r.status === "cancelled" ? "stopped" : "running",
        problem: r.said === null ? null : r.said.replace(/<\/?tool_use_error>/g, "").trim() || null,
        at: r.created_at,
      })),
      worked: count("completed"),
      failed: count("failed"),
    };
  }

  /** The ones that are on for this repo and this agent (null = a chat without one). */
  forChat(projectId: string, agent: string | null): SessionTool[] {
    const team = this.teamList();
    const off = new Set((this.db.prepare("SELECT id FROM plugins WHERE is_on = 0").all() as { id: string }[]).map((p) => p.id));
    return this.rows().flatMap((r) => {
      if (r.plugin !== null && off.has(r.plugin)) return [];
      const s = this.serverOf(r);
      if (!s.on || (s.repos !== null && !s.repos.includes(projectId)) || (agent !== null && s.agents !== null && !s.agents.includes(agent))) return [];
      return [{ id: s.id, name: s.name, about: s.about || (team[s.name] ?? ""), version: r.updated_at }];
    });
  }

  /** With the secrets filled in. Never log or show it. */
  async connection(id: string): Promise<Connection> {
    const s = this.get(id);
    const values: Record<string, string> = {};
    for (const v of s.values) {
      const value = v.secret ? await this.secrets.get(secretName(id, v.name)) : v.value;
      if (value === null) throw new ToolServerError(`${v.name} is not in ${KEPT_IN} any more. Open Settings, MCP servers, change this one and fill it in again.`);
      values[v.name] = v.secret ? value : filled(value);
    }
    // Written as `${NAME}` it was no secret yet when it was saved.
    const words = s.args.map(filled);
    const shown = words.findIndex((w, i) => w !== s.args[i] && isSecretWord(w, words[i - 1]));
    if (shown >= 0) throw new ToolServerError(`${s.args[shown]} puts a password or key into the command, where every program on this computer can see it. Take it out of the command in Settings, under MCP servers, and add it as a secret value instead.`);
    return s.kind === "program" ? { type: "stdio", command: filled(s.command), args: words, env: values } : { type: "http", url: filled(s.url), headers: values };
  }

  private keep(id: string, result: Omit<ToolTest, "at">, version?: string): void {
    // What it had when it last worked still says what it is for.
    const known = result.ok ? result.tools : (this.rows().find((r) => r.id === id && r.tested_json !== null) ? (this.get(id).tested?.tools ?? []) : []);
    // Changed while it was tried: the answer is about the old one.
    this.db.prepare("UPDATE tool_servers SET tested_json = ? WHERE id = ? AND updated_at = COALESCE(?, updated_at)").run(JSON.stringify({ ...result, tools: known, at: new Date().toISOString() }), id, version ?? null);
    this.changes.tell("tools");
  }

  /** `MCP.md` of the team rules repo: a heading per tool, and when to use it. */
  private teamList(): Record<string, string> {
    const { teamRepo } = this.settings.get();
    if (teamRepo === null) return {};
    let text: string | null = null;
    try {
      text = readText(join(teamRepo, "MCP.md")) ?? readText(join(teamRepo, "global", "MCP.md"));
    } catch {
      return {};
    }
    const out: Record<string, string> = {};
    for (const part of (text ?? "").split(/^## /m).slice(1)) {
      const [head = "", ...rest] = part.split("\n");
      const name = head.trim().toLowerCase();
      if (NAME.test(name)) out[name] = rest.join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_ABOUT);
    }
    return out;
  }

  private rows(): Row[] {
    return this.db.prepare("SELECT * FROM tool_servers ORDER BY name").all() as unknown as Row[];
  }
  private row(id: string): Row {
    const row = this.db.prepare("SELECT * FROM tool_servers WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw gone();
    return row;
  }
  private get(id: string): ToolServer {
    return this.serverOf(this.row(id));
  }
  private serverOf(r: Row): ToolServer {
    return { id: r.id, name: r.name, on: r.is_on === 1, ...(JSON.parse(r.fields_json) as Stored), tested: r.tested_json === null ? null : (JSON.parse(r.tested_json) as ToolTest), plugin: r.plugin };
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work, work);
    this.last = next.catch(() => {});
    return next;
  }
}

/** Also "--token abc": the name in one word, the value in the next. */
const isSecretWord = (word: string, before: string | undefined) => secretLine(word) !== null || secretLine(`${before?.replace(/^-+/, "")}: ${word}`) !== null;

let lastStamp = 0;
/** Never twice the same, also within a millisecond. */
function stamp(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

/** `${NAME}` → from the environment the app was started in; `${NAME:-other}` → else this. */
function filled(text: string): string {
  return text.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (_, name: string, other: string | undefined) => {
    const value = process.env[name] || other;
    if (value === undefined) throw new ToolServerError(`\${${name}} has no value on this computer. Set it before you start Z7 Code, or write the value itself.`);
    return value;
  });
}

export function checkFields(given: unknown): ToolServerFields {
  const f = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  const unreadable = bad("The page sent something the server could not read. Reload the page and try again.");
  const names = (v: unknown): string[] | null => {
    if (v === null) return null;
    if (!Array.isArray(v) || v.length > 500 || v.some((x) => typeof x !== "string" || x.length > 200)) throw unreadable;
    return [...new Set(v as string[])];
  };
  if (typeof f.name !== "string" || typeof f.about !== "string" || typeof f.command !== "string" || typeof f.url !== "string" || !Array.isArray(f.values)) throw unreadable;
  const name = f.name.trim().toLowerCase().replace(/\s+/g, "-");
  if (!NAME.test(name) || name.includes("__")) throw bad("Give it a short name that starts with a letter, with only letters, numbers and dashes, like linear.");
  // Scripts of plugins are called so, and those that only read run without a question.
  if (name.startsWith("plugin-")) throw bad("The name can't start with plugin-. Leave that part out.");
  if (TAKEN.has(name)) throw bad(`The name ${name} is already used by the app. Pick another one.`);
  const about = f.about.replace(/\s+/g, " ").trim();
  if (about.length > MAX_ABOUT) throw bad(`Keep the line about when to use it under ${MAX_ABOUT} letters.`);
  const kind = f.kind === "program" || f.kind === "address" ? f.kind : null;
  if (!kind) throw unreadable;
  const args = kind === "program" ? (names(f.args) === null ? [] : (f.args as string[])) : [];
  const command = kind === "program" ? f.command.trim() : "";
  const url = kind === "address" ? f.url.trim() : "";
  if (kind === "program") {
    if (command === "" || /[\n\0]/.test(command)) throw bad("Write the program to start, for example npx.");
    if (/\s/.test(command) && !command.startsWith("/")) throw bad("Write only the program here, and the words after it in the field below.");
    if (args.some((a) => a.includes("\0")) || args.length > 100) throw unreadable;
    if (args.some((a, i) => isSecretWord(a, args[i - 1]))) throw bad("One of the words after the program looks like a password or key. Everybody on this computer could see it there. Add it as a secret value instead.");
  } else {
    const at = URL.parse(url.replace(/\$\{[^}]*\}/g, "x"));
    const here = at?.hostname === "localhost" || at?.hostname === "127.0.0.1";
    if (!at || !(at.protocol === "https:" || (at.protocol === "http:" && here))) throw bad("Write the full address, starting with https://.");
    if (at.username !== "" || at.password !== "" || secretLine(url) !== null) throw bad("The address holds a password or key. Take it out and add it as a secret value instead.");
  }
  const values = (f.values as Record<string, unknown>[]).map((v): ToolValue => {
    if (typeof v?.name !== "string" || typeof v.secret !== "boolean" || !(v.value === null || typeof v.value === "string")) throw unreadable;
    const label = v.name.trim();
    if (!(kind === "program" ? /^[A-Za-z_]\w{0,80}$/ : /^[A-Za-z0-9-]{1,80}$/).test(label)) throw bad(kind === "program" ? `"${label}" can't be the name of a value. Use letters, numbers and "_", like API_KEY.` : `"${label}" can't be the name of a header. It looks like Authorization.`);
    const value = v.value;
    if (value !== null && /[\r\n\0]/.test(value)) throw bad(`The value of ${label} has a line break in it. Paste it again without.`);
    if (v.secret ? value === "" : !value) throw bad(`Fill in ${label}.`);
    if (!v.secret && secretLine(`${label}: ${value}`) !== null) throw bad(`${label} looks like a password or key. Mark it as secret, so it is kept in ${KEPT_IN}.`);
    return { name: label, secret: v.secret, value };
  });
  if (values.length > 50 || new Set(values.map((v) => v.name.toLowerCase())).size !== values.length) throw bad("Two values have the same name. Keep one of them.");
  return { name, about, repos: names(f.repos), agents: names(f.agents), kind, command, args, url, values };
}
