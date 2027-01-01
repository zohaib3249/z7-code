import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { isFolder, readText, writeText } from "../skills/files.ts";
import { readFrontMatter, writeFrontMatter } from "../skills/frontMatter.ts";
import type { InstalledSkills } from "../skills/skillFiles.ts";
import type { ToolServers } from "../tools/servers/servers.ts";
import { atAddress, nameOf, pasted, serversIn, toFields } from "./mcpText.ts";
import { fetchRepo, inside, placeText, pluginAt, NOTHING_ELSE, pointsAt, skillAbout, thingsIn, type Thing } from "./source.ts";
import type { Closed } from "../lib/lock.ts";
import type { Secrets } from "../lib/keychain.ts";
import { NO_PROGRAMS, rightsOf, runsOf } from "./manifest.ts";
import { runProgram, type Ran } from "./run.ts";
import type { Added, CommandSaid, FilledSetting, FoundInClaude, Looked, PluginList, PluginRow, Programs, ScriptField, SessionPlugin } from "./types.ts";
import { shellLine } from "../lib/powershell.ts";

/** What stands in the table. `parts` = where each skill lies in the kept copy. */
interface Kept extends Omit<PluginRow, "id" | "on" | "tools" | "addedAt" | "skills" | "runs" | "commands" | "settings" | "missing"> {
  skills: { name: string; about: string; parts: string[] }[];
  /** To get a newer one: what the user gave, and which thing in it. */
  source: string;
  key: string;
  /** Left out by those from before plugins could have it. */
  programs?: Programs;
  /** Files with an agent. */
  agents?: string[];
  /** What the user filled in. A secret is in the Keychain, and only its name stands here. */
  values?: Record<string, string>;
  secrets?: string[];
}
type Mine = Kept & { id: string; on: boolean; addedAt: string };
/** Where a program of a plugin runs. `folder` null = in an empty one. */
export interface Where {
  folder: string | null;
  closed?: Closed | undefined;
}
interface Row {
  id: string;
  data_json: string;
  is_on: number;
  added_at: string;
}
interface Look {
  id: string;
  source: string;
  from: string;
  things: Thing[];
  /** Fetched for this, so removed after. */
  temp: string | null;
  /** The user gave it with its values. */
  typed: boolean;
}

const NAME = /^[A-Za-z0-9][\w-]{0,79}$/;
const MOST_BYTES = 200_000_000;
const MOST_FILES = 20_000;
const MOST_LOOKS = 3;
const FROM_CLAUDE = "claude:";
const NOTHING = "Nothing to add was found there. A plugin has a folder .claude-plugin, and a skill a file SKILL.md. For an MCP server paste its settings or the command from its instructions.";
const secretName = (id: string, name: string) => `plugin:${id}:${name}`;
const MOST_VALUE = 2_000;
/** As much as an agent reads of what a script says. */
const MOST_SAID = 30_000;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Plugins and skills the user added, each a copy in the app's folder. */
export class Plugins implements InstalledSkills {
  private readonly db: DatabaseSync;
  private readonly tools: ToolServers;
  private readonly secrets: Secrets;
  private readonly changes: Changes;
  private readonly folder: string;
  private readonly home: string;
  private readonly protocols: string | undefined;
  /** The last ones the user looked at. */
  private looks: Look[] = [];
  /** One at a time, so two never write the same folder. */
  private last: Promise<unknown> = Promise.resolve();
  /** Programs that run right now. `of` = the chat it runs for, or what the page calls its own. */
  private readonly going = new Set<{ plugin: string; of: string | null; stop: AbortController }>();

  /** `home`, `protocols`: others for tests. */
  constructor({ db, tools, secrets, changes, dataDir, home = homedir(), protocols }: { db: DatabaseSync; tools: ToolServers; secrets: Secrets; changes: Changes; dataDir: string; home?: string; protocols?: string }) {
    this.db = db;
    this.tools = tools;
    this.secrets = secrets;
    this.changes = changes;
    this.folder = join(dataDir, "plugins");
    this.home = home;
    this.protocols = protocols;
  }

  list(): PluginList {
    const servers = this.tools.list().servers;
    const plugins = this.rows().map((r) => ({ id: r.id, on: r.on, addedAt: r.addedAt, kind: r.kind, title: r.title, about: r.about, version: r.version, from: r.from, left: r.left, runs: runsOf(r.programs ?? NO_PROGRAMS, (r.agents ?? []).map((a) => basename(a, ".md"))), commands: r.programs?.commands ?? [], settings: settingsOf(r), missing: missingOf(r), skills: r.skills.map(({ name, about }) => ({ name, about })), tools: servers.filter((s) => s.plugin === r.id).map((s) => s.name) }));
    return { plugins, found: this.inClaude().map(({ key, kind, title, about }) => ({ key, kind, title, about })) };
  }

  /** For the skills of a chat. */
  sources(): ReturnType<InstalledSkills["sources"]> {
    return this.rows().flatMap((r) => (r.on ? [{ title: r.title, root: join(this.folder, r.id), skills: r.skills }] : []));
  }

  /** For the agents of a chat. */
  agentFiles(): { title: string; root: string; files: string[][] }[] {
    return this.rows().flatMap((r) => (r.on && r.agents?.length ? [{ title: r.title, root: join(this.folder, r.id), files: r.agents.map((a) => a.split(sep)) }] : []));
  }

  /** The programs of those that are on. In a chat that only looks, those that only read. */
  forChat(looks: boolean): SessionPlugin[] {
    return this.rows().flatMap(({ id, title, on, programs }) => {
      const scripts = programs?.scripts.filter((s) => !looks || !s.changes) ?? [];
      const hooks = programs?.hooks ?? [];
      return on && scripts.length + hooks.length > 0 ? [{ id, title, scripts, hooks }] : [];
    });
  }

  /** What is there to add. `text` = whatever the instructions of a plugin, skill or tool server say. */
  async look(text: string): Promise<Looked> {
    const look = await this.lookAt(text);
    this.keepLook(look);
    const { things, id, from } = look;
    const names = new Set(this.tools.list().servers.map((s) => s.name));
    const here = new Set(this.rows().map((r) => r.key));
    return { id, from, items: things.map((t) => ({ key: t.key, kind: t.kind, title: t.title, about: t.about, skills: t.dir === null ? null : t.kind === "skill" ? [t.title] : [...new Set([...t.skills.map((s) => (s === "" ? t.title : basename(s))), ...t.commands.map((c) => basename(c, ".md"))])], tools: Object.keys(t.servers), left: t.left, runs: runsOf(t.programs, t.agents.map((a) => basename(a, ".md"))), broken: t.broken, here: t.kind === "tool" ? names.has(nameOf(t.title)) : here.has(t.key) })) };
  }

  async add(lookId: string, keys: readonly string[]): Promise<Added> {
    const look = this.looks.find((l) => l.id === lookId);
    if (!look) throw new AppError("conflict", "This list is from a while ago. Look again, then add.");
    const things = look.things.filter((t) => keys.includes(t.key));
    if (things.length === 0) throw new AppError("bad_request", "Pick what to add first.");
    return this.addAll(look, things);
  }

  /** One of those from the user's own Claude Code. Nothing is changed there. */
  async addFound(key: string): Promise<Added> {
    const found = this.inClaude().find((f) => f.key === key);
    if (!found) throw new AppError("not_found", "This is not in your Claude Code any more, or it was added already.");
    return this.addAll(found.look, [found.thing]);
  }

  turn(id: string, on: boolean): PluginList {
    const row = this.get(id);
    const missing = on ? missingOf(row) : [];
    if (missing.length > 0) throw new AppError("conflict", `${row.title} needs ${missing.join(" and ")} from you first. Fill ${missing.length === 1 ? "that" : "those"} in under Settings, Plugins, then switch it on.`);
    this.db.prepare("UPDATE plugins SET is_on = ? WHERE id = ?").run(on ? 1 : 0, id);
    if (!on) this.stopAll((g) => g.plugin === id);
    this.tell();
    return this.list();
  }

  /** Something in it runs by itself or for agents. */
  hasPrograms(id: string): boolean {
    const row = this.rows().find((r) => r.id === id);
    return row !== undefined && (rightsOf(row.programs ?? NO_PROGRAMS, []).length > 0 || this.serversOf(id).length > 0);
  }

  /** The user's own settings of a plugin. A secret that is null stays as it is. */
  save(id: string, given: Record<string, unknown>): Promise<PluginList> {
    return this.inTurn(async () => {
      const row = this.get(id);
      const values: Record<string, string> = {};
      const secrets = new Set(row.secrets);
      const fresh: [string, string | null][] = [];
      for (const s of row.programs?.settings ?? []) {
        const value = given[s.name];
        if (s.type === "secret" && (value === null || value === undefined)) continue;
        if (typeof value !== "string") throw new AppError("bad_request", `Fill in ${s.title}.`);
        if (value.length > MOST_VALUE || /[\r\n\0]/.test(value)) throw new AppError("bad_request", `What you typed for ${s.title} is too long or has a line break in it. Paste it again without.`);
        if ((s.type === "pick" && value !== "" && !s.options.includes(value)) || (s.type === "yesno" && value !== "true" && value !== "false")) throw new AppError("bad_request", `Pick one of the values for ${s.title}.`);
        if (s.type !== "secret") value !== "" && (values[s.name] = value);
        else {
          fresh.push([s.name, value === "" ? null : value]);
          if (value === "") secrets.delete(s.name);
          else secrets.add(s.name);
        }
      }
      for (const [name, value] of fresh) await (value === null ? this.secrets.remove(secretName(id, name)) : this.secrets.set(secretName(id, name), value));
      const { id: _, on: __, addedAt: ___, ...kept } = row;
      const next = { ...kept, values, secrets: [...secrets] };
      this.db.prepare("UPDATE plugins SET data_json = ? WHERE id = ?").run(JSON.stringify(next), id);
      // It can't work any more.
      if (row.on && missingOf(next).length > 0) this.db.prepare("UPDATE plugins SET is_on = 0 WHERE id = ?").run(id);
      this.tell();
      return this.list();
    });
  }

  /** A tool of an agent. What it says is told to Claude, also when it failed. */
  async script(id: string, name: string, given: Record<string, unknown>, where: Where, of: string, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
    const row = this.onNow(id);
    const script = row.programs?.scripts.find((s) => s.name === name);
    if (!script) throw new AppError("not_found", `${row.title} has no script ${name} any more.`);
    const values = Object.fromEntries(script.fields.flatMap((f) => {
      const v = valueOf(f, given[f.name]);
      return v === null ? [] : [[f.name, v]];
    }));
    const text = (r: Ran) => cut([r.out.trimEnd(), r.err.trimEnd()].filter(Boolean).join("\n") || "It said nothing.");
    const ran = await this.run(row, { ...script, command: wordsOf(script.command, { ...values, plugin: join(this.folder, id) }) }, JSON.stringify(Object.fromEntries(script.fields.flatMap((f) => (given[f.name] === undefined ? [] : [[f.name, given[f.name]]])))), where, of, signal);
    if (ran.how === "done") return { ok: true, text: text(ran) };
    const why = ran.how === "late" ? `It took longer than ${script.seconds} seconds and was ended.` : ran.how === "stopped" ? "It was stopped." : `It failed (${ran.code ?? "it wrote too much, or was ended"}).`;
    return { ok: false, text: `${why}\n${text(ran)}` };
  }

  /** `/name` or its button. `of` = what the page calls this run, to stop it. */
  async command(id: string, name: string, said: string, where: Where, of: string): Promise<CommandSaid> {
    const row = this.onNow(id);
    const command = row.programs?.commands.find((c) => c.name === name);
    if (!command) throw new AppError("not_found", `${row.title} has no command ${name} any more. Reload the page.`);
    const ran = await this.run(row, { ...command, command: wordsOf(command.command, { ...(command.takes === null || said === "" ? {} : { text: said }), plugin: join(this.folder, id) }) }, JSON.stringify({ text: said }), where, of);
    return { how: ran.how, output: [ran.out.trimEnd(), ran.err.trimEnd()].filter(Boolean).join("\n").slice(0, 200_000) };
  }
  /** False = it is not running any more. */
  stop(of: string): boolean {
    return this.stopAll((g) => g.of === of);
  }

  /** One of its hooks, at its moment. `event` = what Claude Code would give it. It never says yes for the user. */
  async hook(id: string, at: number, event: Record<string, unknown>, where: Where, of: string): Promise<HookSaid> {
    const row = this.rows().find((r) => r.id === id && r.on);
    const hook = row?.programs?.hooks[at];
    if (!row || !hook) return {};
    try {
      // Written for sh: on Windows Git's bash runs it when it is there.
      const ran = await this.run(row, { command: shellLine(hook.command, "/bin/sh").flat(), changes: false, internet: true, seconds: hook.seconds }, JSON.stringify(event), where, of);
      if (ran.how === "done" || ran.code === 2) return heard(ran);
      console.warn(`a hook of the plugin ${id} did not work: ${ran.how} ${ran.err.slice(-300)}`);
    } catch (err) {
      console.warn(`a hook of the plugin ${id} could not start`, err);
    }
    return {};
  }

  remove(id: string): Promise<void> {
    return this.inTurn(async () => {
      const row = this.rows().find((r) => r.id === id);
      if (!row) return;
      this.stopAll((g) => g.plugin === id);
      for (const s of this.tools.list().servers) if (s.plugin === id) await this.tools.remove(s.id);
      for (const name of row.secrets ?? []) await this.secrets.remove(secretName(id, name));
      this.db.prepare("DELETE FROM plugins WHERE id = ?").run(id);
      rmSync(join(this.folder, id), { recursive: true, force: true });
      this.tell();
    });
  }

  /** The same again, as it is at its place now. */
  async renew(id: string): Promise<Added> {
    const row = this.get(id);
    if (row.source.startsWith(FROM_CLAUDE)) {
      const found = this.inClaude(true).find((f) => f.key === row.source.slice(FROM_CLAUDE.length));
      if (!found) throw new AppError("conflict", `${row.title} is not in your Claude Code any more. The one here stays as it is.`);
      return this.addAll(found.look, [found.thing]);
    }
    const look = await this.lookAt(row.source);
    try {
      const thing = look.things.find((t) => t.key === row.key);
      if (!thing) throw new AppError("conflict", `${row.title} is not at ${row.from} any more. The one here stays as it is.`);
      return await this.addAll(look, [thing]);
    } finally {
      drop(look);
    }
  }

  close(): void {
    this.stopAll(() => true);
    this.looks.forEach(drop);
    this.looks = [];
  }

  private async run(row: Mine, { command, changes, internet, seconds }: { command: readonly string[]; changes: boolean; internet: boolean; seconds: number }, input: string, { folder, closed }: Where, of: string, signal?: AbortSignal): Promise<Ran> {
    // Seen by `stop` from the start, also while the Keychain is asked.
    const going = { plugin: row.id, of, stop: new AbortController() };
    this.going.add(going);
    try {
      const values = await this.valuesOf(row);
      return await runProgram({ command: command[0]!, args: command.slice(1), plugin: join(this.folder, row.id), cwd: folder, changes, internet, values, input, seconds, closed, signal: signal ? AbortSignal.any([signal, going.stop.signal]) : going.stop.signal });
    } finally {
      this.going.delete(going);
    }
  }
  private stopAll(which: (g: { plugin: string; of: string | null }) => boolean): boolean {
    const some = [...this.going].filter(which);
    for (const g of some) g.stop.abort();
    return some.length > 0;
  }

  /** Only for the plugin's own programs. Never log or show it. */
  private async valuesOf(row: Mine): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const s of row.programs?.settings ?? []) {
      const value = s.type !== "secret" ? (row.values?.[s.name] ?? s.usual) : row.secrets?.includes(s.name) ? await this.secrets.get(secretName(row.id, s.name)) : null;
      if (value !== null) out[s.name] = value;
      else if (!s.optional) throw new AppError("conflict", `${s.title} of the plugin ${row.title} is not filled in. Fill it in under Settings, Plugins.`);
    }
    return out;
  }

  private async lookAt(text: string): Promise<Look> {
    const given = text.trim();
    const id = randomUUID();
    const servers = pasted(given);
    const tools = (all: Record<string, unknown>): Look => {
      const things = Object.entries(all).map(([title, raw]) => toolThing(title, raw));
      if (things.length === 0) throw new AppError("bad_request", "No MCP server could be read from this. Paste the whole part from its instructions, with the outer brackets, or the full command.");
      return { id, source: given, from: "what you pasted", things, temp: null, typed: true };
    };
    if (servers) return tools(servers);
    const at = pointsAt(given);
    if (!at) {
      if (/^https?:\/\//.test(given)) return tools(atAddress(given));
      throw new AppError("bad_request", "Write a repo like owner/name, a web address, a folder on this Mac, or paste the settings of an MCP server.");
    }
    const from = placeText(at);
    if (at.kind === "folder") {
      if (!isFolder(at.path)) throw new AppError("not_found", `There is no folder ${from}. Check the path.`);
      const things = thingsIn(at.path, basename(at.path));
      if (things.length === 0) throw new AppError("not_found", NOTHING);
      return { id, source: given, from, things, temp: null, typed: true };
    }
    const temp = await fetchRepo(at.remote, this.protocols);
    try {
      const root = inside(temp, at.remote.path);
      if (root === null || !isFolder(root)) throw new AppError("not_found", `This repo has no folder ${at.remote.path}. Check the address.`);
      const things = thingsIn(root, at.remote.path === "" ? at.name : basename(at.remote.path));
      if (things.length === 0) throw new AppError("not_found", NOTHING);
      return { id, source: given, from, things, temp, typed: false };
    } catch (err) {
      rmSync(temp, { recursive: true, force: true });
      throw err;
    }
  }

  private keepLook(look: Look): void {
    this.looks.push(look);
    while (this.looks.length > MOST_LOOKS) drop(this.looks.shift()!);
  }

  private addAll(look: Look, things: readonly Thing[]): Promise<Added> {
    return this.inTurn(async () => {
      const out: Added = { added: [], notes: [], fill: [] };
      for (const thing of things) {
        try {
          await this.addOne(look, thing, out);
        } catch (err) {
          // The others are added all the same.
          if (things.length === 1 || !(err instanceof AppError)) throw err;
          out.notes.push(`${thing.title} was not added. ${err.message}`);
        }
      }
      this.tell();
      return out;
    });
  }

  private async addOne(look: Look, thing: Thing, out: Added): Promise<void> {
    if (thing.kind === "tool") {
      await this.addServers(thing, null, look.typed || (look.source.startsWith(FROM_CLAUDE) && "plain"), undefined, out);
      return;
    }
    if (thing.dir !== null) return this.install(look, thing, out);
    const temp = await fetchRepo(thing.remote!, this.protocols);
    try {
      const dir = inside(temp, thing.remote!.path);
      if (dir === null || !isFolder(dir)) throw new AppError("conflict", "It is not at the place its list names. Tell the people who keep that list.");
      await this.install(look, { ...pluginAt(dir, thing.entry!), key: thing.key }, out);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  private async install(look: Look, thing: Thing, out: Added): Promise<void> {
    if (thing.broken !== null) throw new AppError("conflict", `${thing.broken} Put it right there, or tell the people who made it, then add it again.`);
    const before = this.rows().find((r) => r.key === thing.key);
    const id = before?.id ?? this.freeId(thing.title);
    const to = join(this.folder, id);
    const half = `${to}.new`;
    rmSync(half, { recursive: true, force: true });
    try {
      const single = thing.kind === "skill" ? skillName(thing.title) : null;
      copyTree(thing.dir!, thing.root ?? thing.dir!, single === null ? half : join(half, "skills", single));
      const skills: Kept["skills"] = [];
      const unfit: string[] = [];
      for (const at of single === null ? thing.skills : [join("skills", single)]) {
        const parts = at === "" ? [] : at.split(sep);
        const name = parts.at(-1) ?? skillName(skillAbout(half)?.name ?? thing.title);
        // The plugin is one skill itself: its folder needs a name.
        if (parts.length === 0) {
          copyTree(thing.dir!, thing.root ?? thing.dir!, join(half, "skills", name));
          parts.push("skills", name);
        }
        const about = skillAbout(join(half, ...parts));
        if (about && NAME.test(name)) skills.push({ name, about: about.description, parts });
        else unfit.push(name);
      }
      for (const path of thing.commands) {
        const name = basename(path, ".md");
        if (!NAME.test(name) || skills.some((s) => s.name === name)) continue;
        const about = commandAsSkill(join(half, path), join(half, "skills", name), name, thing.title);
        if (about !== null) skills.push({ name, about, parts: ["skills", name] });
      }
      const servers = Object.keys(thing.servers).length;
      const { scripts, commands, hooks } = thing.programs;
      if (skills.length + servers + thing.agents.length + scripts.length + commands.length + hooks.length === 0) throw new AppError("conflict", `Nothing in it can be used here.${thing.left.length > 0 ? ` It only has ${thing.left.join(" and ")}, and those are not taken.` : ""}`);
      const others = this.rows().filter((r) => r.id !== id);
      const twice = skills.flatMap((s) => others.flatMap((o) => (o.skills.some((x) => x.name === s.name) ? [`${s.name} (also in ${o.title})`] : [])));
      // What the user said yes to before. Anything new of it is asked about again.
      const had = before && new Set(rightsOf(before.programs ?? NO_PROGRAMS, this.serversOf(id)));
      const fresh = rightsOf(thing.programs, Object.keys(thing.servers).map(nameOf)).filter((r) => !had?.has(r));
      const { settings } = thing.programs;
      const staysSecret = (name: string) => settings.some((s) => s.name === name && s.type === "secret");
      const secrets = before?.secrets?.filter(staysSecret) ?? [];
      const values = Object.fromEntries(Object.entries(before?.values ?? {}).filter(([name, v]) => settings.some((s) => s.name === name && s.type !== "secret" && (s.type !== "pick" || s.options.includes(v)) && (s.type !== "yesno" || v === "true" || v === "false"))));
      for (const name of before?.secrets ?? []) if (!staysSecret(name)) await this.secrets.remove(secretName(id, name));
      this.stopAll((g) => g.plugin === id);
      rmSync(to, { recursive: true, force: true });
      renameSync(half, to);
      const kept: Kept = { kind: thing.kind as Kept["kind"], title: thing.title, about: thing.about, version: thing.version, from: look.from, skills, left: thing.left, source: look.source, key: thing.key, programs: thing.programs, agents: thing.agents, values, secrets };
      const missing = missingOf(kept);
      const on = (before?.on ?? true) && fresh.length === 0 && missing.length === 0;
      this.db.prepare("INSERT INTO plugins (id, data_json, is_on, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET data_json = excluded.data_json, is_on = excluded.is_on, added_at = excluded.added_at").run(id, JSON.stringify(kept), on ? 1 : 0, new Date().toISOString());
      out.added.push(thing.title);
      if (missing.length > 0) out.notes.push(`${thing.title} is off: it needs ${missing.join(" and ")} from you. Fill ${missing.length === 1 ? "that" : "those"} in in its row below, then switch it on.`);
      else if (fresh.length > 0) out.notes.push(before ? `The newer ${thing.title} runs something it did not run before, so it is off now. Look at what is in it, then switch it on again.` : `${thing.title} is off, because it runs programs on this computer. Look at what is in it, then switch it on.`);
      if (unfit.length > 0) out.notes.push(`${unfit.join(", ")} can’t be used: its file SKILL.md has no description.`);
      if (twice.length > 0) out.notes.push(`Two skills have the same name, and the one added first is used: ${twice.join(", ")}.`);
      if (thing.left.length > 0) out.notes.push(`${thing.title} also has ${thing.left.join(" and ")}. Those are not used here, so parts of it that depend on them do nothing.`);
      await this.addServers(thing, id, false, to, out);
    } finally {
      rmSync(half, { recursive: true, force: true });
    }
  }

  private async addServers(thing: Thing, plugin: string | null, known: boolean | "plain", root: string | undefined, out: Added): Promise<void> {
    for (const [title, raw] of Object.entries(thing.servers)) {
      const fields = toFields(title, raw, { known: plugin !== null || known, about: thing.kind === "plugin" ? thing.about : "", ...(root === undefined ? {} : { root }) });
      if (!fields) continue;
      if (this.tools.list().servers.some((s) => s.name === fields.name)) {
        // Got again: what the user filled in stays.
        if (plugin === null) throw new AppError("conflict", `There is already a tool called ${fields.name}. Change that one, or remove it first.`);
        continue;
      }
      try {
        const { server, missing } = await this.tools.add(fields, plugin);
        if (plugin === null) out.added.push(fields.name);
        if (missing.length > 0) {
          out.fill.push(server.id);
          out.notes.push(`The MCP server ${fields.name} needs ${missing.join(" and ")} from you. It is off until you fill ${missing.length === 1 ? "that" : "those"} in, in Settings under MCP servers.`);
        }
      } catch (err) {
        if (plugin === null || !(err instanceof AppError)) throw err;
        out.notes.push(`Its tool ${title} was not added. ${err.message}`);
      }
    }
  }

  /** `all` = also what is here already. Of tool servers the names, commands and plain values: their keys are not taken along. */
  private inClaude(all = false): (FoundInClaude & { look: Look; thing: Thing })[] {
    const claude = join(this.home, ".claude");
    const here = new Set(this.rows().map((r) => r.key));
    const names = new Set(this.tools.list().servers.map((s) => s.name));
    const out: (FoundInClaude & { look: Look; thing: Thing })[] = [];
    const put = (thing: Thing) => {
      const isHere = thing.kind === "tool" ? names.has(nameOf(thing.title)) : here.has(thing.key);
      if ((isHere && !all) || out.some((o) => o.key === thing.key)) return;
      out.push({ key: thing.key, kind: thing.kind, title: thing.title, about: thing.about, thing, look: { id: "", source: `${FROM_CLAUDE}${thing.key}`, from: "your Claude Code", things: [thing], temp: null, typed: false } });
    };
    const plugins = (json(join(claude, "plugins/installed_plugins.json"))?.plugins ?? {}) as Record<string, { installPath?: unknown }[]>;
    for (const [name, places] of Object.entries(plugins)) {
      const path = Array.isArray(places) ? places.find((p) => typeof p?.installPath === "string" && isFolder(p.installPath))?.installPath : undefined;
      if (typeof path !== "string") continue;
      const thing = pluginAt(path, { name: name.split("@")[0] });
      if (thing.skills.length + thing.commands.length + thing.agents.length + Object.keys(thing.servers).length + rightsOf(thing.programs, []).length > 0) put(thing);
    }
    for (const thing of isFolder(join(claude, "skills")) ? skillFolders(join(claude, "skills")) : []) put(thing);
    for (const [title, raw] of Object.entries(serversIn({ mcpServers: json(join(this.home, ".claude.json"))?.mcpServers ?? {} }))) put(toolThing(title, raw));
    return out;
  }

  private freeId(title: string): string {
    const name = nameOf(title);
    const taken = new Set(this.rows().map((r) => r.id));
    for (let n = 1; ; n++) if (!taken.has(n === 1 ? name : `${name}-${n}`)) return n === 1 ? name : `${name}-${n}`;
  }

  private get(id: string): Mine {
    const row = this.rows().find((r) => r.id === id);
    if (!row) throw gone();
    return row;
  }
  private onNow(id: string): Mine {
    const row = this.get(id);
    if (!row.on) throw new AppError("conflict", `The plugin ${row.title} is off. Switch it on under Settings, Plugins.`);
    return row;
  }
  private serversOf(id: string): string[] {
    return this.tools.list().servers.flatMap((s) => (s.plugin === id ? [s.name] : []));
  }
  private rows(): Mine[] {
    return (this.db.prepare("SELECT * FROM plugins ORDER BY added_at, id").all() as unknown as Row[]).map((r) => ({ ...(JSON.parse(r.data_json) as Kept), id: r.id, on: r.is_on === 1, addedAt: r.added_at }));
  }
  private tell(): void {
    this.changes.tell("agents");
    this.changes.tell("tools");
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work, work);
    this.last = next.catch(() => {});
    return next;
  }
}

export interface HookSaid {
  /** Why the step may not be done. */
  deny?: string;
  /** Why the user is asked first. */
  ask?: string;
  /** For Claude to know. */
  say?: string;
}
/** As Claude Code takes it: a refusal ends with 2 and says why; else it is text, or JSON that says which. */
function heard({ code, out, err }: Ran): HookSaid {
  if (code === 2) return { deny: cut(err.trim() || "The plugin refused this.") };
  const text = out.trim();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
    if (typeof json !== "object" || json === null) throw new Error("text");
  } catch {
    return text === "" ? {} : { say: cut(text) };
  }
  const own = (json.hookSpecificOutput ?? {}) as Record<string, unknown>;
  const words = (...all: unknown[]) => cut(String(all.find((w) => typeof w === "string" && w !== "") ?? "The plugin did not say why."));
  const say = typeof own.additionalContext === "string" && own.additionalContext !== "" ? { say: cut(own.additionalContext) } : {};
  if (own.permissionDecision === "deny" || json.decision === "block") return { ...say, deny: words(own.permissionDecisionReason, json.reason) };
  return own.permissionDecision === "ask" ? { ...say, ask: words(own.permissionDecisionReason, json.reason) } : say;
}

const cut = (text: string) => (text.length <= MOST_SAID ? text : `${text.slice(0, MOST_SAID)}\n(${text.length - MOST_SAID} more letters were left out)`);

const settingsOf = (r: Kept): FilledSetting[] => (r.programs?.settings ?? []).map((s) => ({ ...s, value: s.type === "secret" ? null : (r.values?.[s.name] ?? s.usual), kept: s.type === "secret" && (r.secrets ?? []).includes(s.name) }));
const missingOf = (r: Kept): string[] => settingsOf(r).flatMap((s) => (!s.optional && !s.kept && s.value === null ? [s.title] : []));

/** What stands in the command for a field. Null = it was left out, and may be. Said to Claude. */
function valueOf({ name, type, options, optional }: ScriptField, given: unknown): string | null {
  const wrong = (what: string) => new AppError("bad_request", `"${name}" must be ${what}.`);
  if (given === undefined || given === null || given === "") {
    if (optional) return null;
    throw new AppError("bad_request", `Give "${name}".`);
  }
  if (type === "number") {
    if (typeof given !== "number" || !Number.isFinite(given)) throw wrong("a number");
  } else if (type === "yesno") {
    if (typeof given !== "boolean") throw wrong("true or false");
  } else if (typeof given !== "string" || given.length > 50_000 || given.includes("\0")) throw wrong("text, not too long");
  else if (type === "pick" && !options.includes(given)) throw wrong(`one of ${options.join(", ")}`);
  // Alone in its place it would be taken for an option of the program.
  else if (given.startsWith("-")) throw wrong("text that does not begin with a dash");
  return String(given);
}

/** A word with a field that was left out is left out too. */
const wordsOf = (command: readonly string[], fields: Record<string, string>): string[] =>
  command.flatMap((word) => {
    const names = [...word.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    return names.some((n) => !Object.hasOwn(fields, n)) ? [] : [word.replace(/\{(\w+)\}/g, (_, n: string) => fields[n]!)];
  });

const gone = () => new AppError("not_found", "This is not there any more. It may have been removed in another tab.");
const drop = (look: Look) => look.temp !== null && rmSync(look.temp, { recursive: true, force: true });
const skillName = (title: string) => (NAME.test(title) ? title : nameOf(title));
const toolThing = (title: string, raw: unknown): Thing => ({ key: `tool:${title}`, kind: "tool", title, about: "", version: null, dir: null, skills: [], servers: { [title]: raw }, ...NOTHING_ELSE });

/** Also those that are links to somewhere else, as some programs put them there. */
function skillFolders(folder: string): Thing[] {
  return readdirSync(folder).flatMap((name) => {
    const dir = join(folder, name);
    const about = name.startsWith(".") || !isFolder(dir) ? null : skillAbout(dir);
    return about === null ? [] : [{ key: `skill:${name}`, kind: "skill" as const, title: name, about: about.description, version: null, dir, skills: [""], servers: {}, ...NOTHING_ELSE }];
  });
}

function json(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A command is a skill the user calls by name. Returns what it is for; null = it can't be read. */
function commandAsSkill(file: string, to: string, name: string, plugin: string): string | null {
  try {
    const { values, body } = readFrontMatter(readText(file) ?? "");
    if (body.trim() === "") return null;
    const given = values.get("description");
    const about = typeof given === "string" && given !== "" ? given : `The command ${name} of ${plugin}. Only when the user asks for it.`;
    writeText(join(to, "SKILL.md"), writeFrontMatter("", { name, description: about }, `${body.replace(/\$ARGUMENTS|\$\{ARGUMENTS\}|\$\d\b/g, "(what the user wrote with it)")}\n`));
    return about;
  } catch {
    return null;
  }
}

/** Links that stay inside are followed, because a plugin may lay its files out that way; others are left out. */
function copyTree(from: string, root: string, to: string): void {
  const top = realpathSync(root);
  let [bytes, files] = [0, 0];
  const walk = (at: string, out: string, above: readonly string[]) => {
    mkdirSync(out, { recursive: true });
    for (const name of readdirSync(at)) {
      if (name === ".git" || name === ".in_use" || name === ".DS_Store") continue;
      let path = join(at, name);
      if (lstatSync(path).isSymbolicLink()) {
        if (!existsSync(path)) continue;
        path = realpathSync(path);
        if (!path.startsWith(top + sep) || above.includes(path)) continue;
      }
      const kind = statSync(path);
      if (kind.isDirectory()) walk(path, join(out, name), [...above, path]);
      else if (kind.isFile()) {
        bytes += kind.size;
        files += 1;
        if (bytes > MOST_BYTES || files > MOST_FILES) throw new AppError("conflict", `It is too big to add (more than ${count(MOST_FILES, "file")} or ${MOST_BYTES / 1_000_000} MB).`);
        copyFileSync(path, join(out, name));
      }
    }
  };
  walk(realpathSync(from), to, [realpathSync(from)]);
}
