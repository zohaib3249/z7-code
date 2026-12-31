import { existsSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { nameFrom, titleOf } from "../../../shared/agentName.ts";
import { readNotHere } from "../../../shared/notHere.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { once } from "../lib/once.ts";
import { readRule, RuleError } from "../guardrails/rules.ts";
import { providerOf } from "../../../shared/providers.ts";
import { CLAUDE_MODELS } from "../providers/claude/models.ts";
import { BUILTIN_AGENTS, EVERY, LEAD, OF_REPO, RULE_WRITER, SPECIALIST } from "./builtin.ts";
import { namesIn, isFolder, pagesBelow, pathInside, readText, secretNote, UnreadableFile, versionOf, writeText } from "./files.ts";
import { FrontMatterError, readFrontMatter, writeFrontMatter } from "./frontMatter.ts";
import { tilde, type Place, type Places } from "./places.ts";
import type { Agent, AgentDraft, AgentFields, AgentList, AgentRef, AgentRow, AgentSaved, AgentSnapshot, AgentUse, ContextFile, HelperSnapshot } from "./types.ts";

/** Of another program it is known only there, so a wrong name shows when one is started. */
const isModel = (id: string) => CLAUDE_MODELS.some((m) => m.id === id) || (providerOf(id) !== "claude" && /^\S{3,200}$/.test(id));
const NAME = /^[a-z0-9][a-z0-9-]{0,49}$/;
const CONTEXT_NAME = /^[A-Za-z0-9][\w.-]{0,60}\.md$/;
export const AGENT_FILE = "agent.md";
/** `draft:<id>` instead of a name: the agent out of that job. */
const DRAFT = "draft:";

/** Claude's tools behind each thing the user can allow. The names are also what stands in the files (`tools: [Read, …]`). */
export const USE_TOOLS: Record<AgentUse, readonly string[]> = {
  read: ["Read", "Grep", "Glob"],
  change: ["Edit", "Write", "NotebookEdit"],
  commands: ["Bash"],
  web: ["WebFetch", "WebSearch"],
  jira: ["Jira"],
};
const USES = Object.keys(USE_TOOLS) as AgentUse[];
const TOOL_USE = new Map<string, AgentUse>([...USES.flatMap((use) => USE_TOOLS[use].map((t) => [t.toLowerCase(), use] as const)), ["ls", "read"], ["multiedit", "change"], ["notebookread", "read"]]);
const USE_WORDS: Record<AgentUse, string> = { read: "read files", change: "change files", commands: "run commands", web: "use the web", jira: "look in Jira" };
/** What the app understands in the part at the top of the file. */
const KEYS = new Set(["name", "description", "tools", "skills", "stop_for_ok", "helpers", "model", "never", "ask", "always_read"]);
/** Not something to allow: asking the user and keeping a list is always fine; helpers have their own list. */
const NO_USE = new Set(["todowrite", "askuserquestion", "exitplanmode", "agent", "task", "skill", "toolsearch"]);

/** Where agents live in each place; the first folder that exists is also where new ones go. */
const FOLDERS: Record<Place["place"], readonly (readonly string[])[]> = {
  computer: [["agents"]],
  team: [["global", "skills", "agents"], ["skills", "agents"]],
  teamRepo: [["agents"]],
  repo: [[".code", "agents"]],
};

export { nameFrom, titleOf };

interface Found extends AgentRef {
  root: string;
  parts: readonly string[];
  /** One of Claude Code: a file of its own, below the repo. Only read here. */
  file?: readonly string[];
  /** Of a plugin: which one, in words. */
  from?: string;
}
/** Where Claude Code keeps the agents of a repo. */
const CLAUDES = [".claude", "agents"];

export class Agents {
  private readonly places: Places;
  private readonly changes: Changes;
  /** One that Claude wrote and that is not saved yet, to try it. */
  draftOf: (id: string) => AgentDraft | null = () => null;
  /** Names of the skills that can be used in a repo. */
  skillsIn: (projectId: string) => string[] = () => [];
  /** Files of the plugins that are on, below `root`. */
  ofPlugins: () => { title: string; root: string; files: string[][] }[] = () => [];

  constructor(places: Places, changes: Changes) {
    this.places = places;
    this.changes = changes;
  }

  /** All agents a repo sees (null = only the ones for every repo), the winning one of each name marked. */
  list(projectId: string | null): AgentList {
    return once(`agents:${projectId}`, () => this.listNow(projectId));
  }
  private listNow(projectId: string | null): AgentList {
    const broken: AgentList["broken"] = [];
    const rows: AgentRow[] = BUILTIN_AGENTS.map((a) => ({ place: "builtin", name: a.name, title: a.title, description: a.description, used: true, pick: a.name !== RULE_WRITER && a.name !== SPECIALIST, model: a.model }));
    for (const found of this.find(projectId)) {
      try {
        const agent = this.load(found);
        if (!agent) continue;
        // One from a plugin takes nobody's place.
        const used = found.place !== "plugin" || !rows.some((r) => r.name === agent.name);
        if (used) for (const row of rows) if (row.name === agent.name) row.used = false;
        rows.push({ place: agent.place, name: agent.name, title: agent.title, description: agent.description, used, pick: agent.name !== RULE_WRITER, model: agent.model });
      } catch (err) {
        broken.push({ place: found.place, path: tilde(join(found.root, ...(found.file ?? [...found.parts, AGENT_FILE]))), why: whyBroken(err) });
      }
    }
    const homes = [this.places.everyRepo(), ...(projectId === null || readNotHere(projectId) ? [] : [this.places.get(projectId, "repo")])];
    return { agents: rows, broken, note: this.places.teamMissing(), homes: homes.map((p) => ({ place: p.place, folder: tilde(join(p.root, ...homeOf(p))) })) };
  }

  get(projectId: string | null, ref: AgentRef): Agent {
    if (ref.place === "builtin") {
      const found = BUILTIN_AGENTS.find((a) => a.name === ref.name);
      if (!found) throw notFound();
      return { ...found, place: "builtin", folder: "Comes with Z7 Code", version: "builtin", problems: [] };
    }
    const at = this.find(projectId).find((f) => f.place === ref.place && f.name === ref.name);
    let agent: Agent | null;
    try {
      agent = at ? this.load(at) : null;
    } catch (err) {
      throw new AppError("conflict", `The file of this agent can't be used. ${whyBroken(err)}`);
    }
    if (!agent) throw notFound();
    if (projectId === null) return agent;
    const others = agent.helpers.length > 0 ? this.list(projectId).agents.map((a) => a.name) : [];
    const skills = agent.skills.length > 0 ? this.skillsIn(projectId) : [];
    const problems = [
      ...agent.helpers.filter((h) => h !== EVERY && h !== OF_REPO && !others.includes(h)).map((h) => `It should call the agent "${h}", which is not there or can't be used.`),
      ...agent.skills.filter((s) => !skills.includes(s)).map((s) => `It should start with the skill "${s}", which is not there, can't be used, or is not in this repo's list of skills.`),
    ];
    return { ...agent, problems: [...agent.problems, ...problems] };
  }

  /**
   * Write an agent. `version` = what the page had opened, null = a new one. A changed file is never written over:
   * the caller gets the newer one instead. One that is built in or came with a plugin is saved as a copy for every repo.
   */
  async save(projectId: string | null, ref: AgentRef, given: unknown, version: string | null): Promise<AgentSaved> {
    if (!NAME.test(ref.name)) throw new AppError("bad_request", "Use a name with letters and numbers, for example Report expert.");
    if (ref.name === EVERY || ref.name === OF_REPO) throw new AppError("bad_request", `An agent can't be called "${ref.name}". Pick another name.`);
    if (version !== null && ref.place !== "plugin") this.notClaudes(projectId, ref);
    const fields = checkFields(given);
    const comes = ref.place === "builtin" || ref.place === "plugin";
    const place = comes ? this.places.everyRepo() : this.places.get(projectId, ref.place as Place["place"]);
    const target: Found = { place: place.place, name: ref.name, root: place.root, parts: [...homeOf(place), ref.name] };
    const isNew = version === null || comes;
    const path = pathInside(target.root, [...target.parts, AGENT_FILE]);
    const now = this.loadOrNull(target);
    if (isNew ? existsSync(path) : now?.version !== version) {
      if (isNew && !comes) throw new AppError("conflict", `There is already an agent called ${titleOf(ref.name)} there. Pick another name.`);
      return { saved: false, theirs: now };
    }
    const folder = pathInside(target.root, target.parts);
    const before = readText(join(folder, AGENT_FILE)) ?? "";
    // Checked before anything is written, so a bad name leaves nothing half done.
    const context = fields.context.map((c) => ({ ...c, path: pathInside(target.root, [...target.parts, "context", c.name]) }));
    for (const c of context) if (readText(c.path) !== c.text) writeText(c.path, c.text);
    for (const old of now?.context ?? []) if (!context.some((c) => c.name === old.name)) rmSync(pathInside(target.root, [...target.parts, "context", old.name]), { force: true });
    writeText(join(folder, AGENT_FILE), agentText(before, ref.name, fields));
    this.changes.tell("agents");
    const agent = this.load(target)!;
    const secrets = [secretNote(fields.instructions, "the instructions"), ...fields.context.map((c) => secretNote(c.text, c.name))].filter((n) => n !== null);
    return { saved: true, agent, notes: [...secrets, ...(await this.places.afterSaving(place))] };
  }

  private notClaudes(projectId: string | null, ref: AgentRef): void {
    if (this.find(projectId).some((f) => f.file && f.place === ref.place && f.name === ref.name)) throw new AppError("bad_request", "This agent belongs to Claude Code: its file is in .claude/agents of the repo. Change or remove it in your editor.");
  }

  /** Takes away the agent's own files, nothing else that lies in its folder. */
  remove(projectId: string | null, ref: AgentRef, version: string): { removed: boolean; theirs: Agent | null } {
    if (ref.place === "builtin") throw new AppError("bad_request", "This agent comes with Z7 Code and can't be removed.");
    if (ref.place === "plugin") throw new AppError("bad_request", "This agent comes with a plugin. Turn the plugin off or remove it under Settings, Plugins.");
    this.notClaudes(projectId, ref);
    const agent = this.get(projectId, ref);
    if (agent.version !== version) return { removed: false, theirs: agent };
    const at = this.find(projectId).find((f) => f.place === ref.place && f.name === ref.name)!;
    const folder = pathInside(at.root, at.parts);
    for (const c of agent.context) rmSync(join(folder, "context", c.name), { force: true });
    rmSync(join(folder, AGENT_FILE), { force: true });
    for (const empty of [join(folder, "context"), folder]) {
      try {
        rmdirSync(empty);
      } catch {
        // something else is in there, or it was a link
      }
    }
    this.changes.tell("agents");
    return { removed: true, theirs: null };
  }

  /** The copy a new chat keeps. */
  snapshot(projectId: string | null, name: string): AgentSnapshot {
    const { agents, broken } = this.list(projectId);
    const used = agents.filter((a) => a.used);
    if (name.startsWith(DRAFT)) {
      const draft = this.draftOf(name.slice(DRAFT.length));
      if (!draft) throw new AppError("not_found", "This agent is not there any more. Make it again.");
      return { ...draft.fields, name: draft.name, title: draft.title, folder: "Not saved yet", helpers: this.helpersOf(projectId, draft.name, draft.fields, used) };
    }
    const row = used.find((a) => a.name === name);
    if (!row) {
      const why = broken.find((b) => b.path.endsWith(`/${name}/${AGENT_FILE}`))?.why;
      throw new AppError("not_found", why ? `The agent ${titleOf(name)} can't be used: ${why}` : `The agent ${titleOf(name)} is not there any more. Pick another one.`);
    }
    const agent = this.get(projectId, row);
    return { ...copyOf(agent), helpers: this.helpersOf(projectId, name, agent, used) };
  }

  private helpersOf(projectId: string | null, self: string, { helpers, uses }: Pick<AgentFields, "helpers" | "uses">, used: readonly AgentRow[]): HelperSnapshot[] {
    const ofRepo = (a: AgentRow) => a.place === "teamRepo" || a.place === "repo";
    const all = used
      .filter((a) => a.name !== self)
      .flatMap((row) => {
        const a = this.get(projectId, row);
        const named = helpers.includes(a.name);
        const general = a.name !== LEAD && a.name !== RULE_WRITER;
        const byRepo = general && helpers.includes(OF_REPO) && ofRepo(row);
        if (!named && !byRepo && !(general && helpers.includes(EVERY))) return [];
        const copy = copyOf(a);
        // Nobody picked this pair by hand, so it gets no more rights through a helper than it has.
        const less = named ? copy : { ...copy, uses: copy.uses.filter((u) => uses.includes(u)) };
        return less.uses.length === 0 && copy.uses.length > 0 ? [] : [{ row, starts: a.helpers, copy: less }];
      });
    // Only those that are in this chat.
    return all.map(({ row, starts, copy }) => ({ ...copy, ...(ofRepo(row) ? { ofRepo: true } : {}), starts: all.filter((o) => o.row.name !== row.name && (starts.includes(o.row.name) || starts.includes(EVERY) || (starts.includes(OF_REPO) && ofRepo(o.row)))).map((o) => o.row.name) }));
  }

  private find(projectId: string | null): Found[] {
    return once(`agents?${projectId}`, () => this.findNow(projectId));
  }
  private findNow(projectId: string | null): Found[] {
    const plugins = this.ofPlugins().flatMap(({ title, root, files }) => files.map((file): Found => ({ place: "plugin", name: claudeName(join(root, ...file)) ?? file.at(-1)!.replace(/\.md$/, ""), root, parts: file.slice(0, -1), file, from: `The plugin ${title}` })));
    const own = this.places.all(projectId).flatMap((place) => {
      const seen = new Set<string>();
      const own = FOLDERS[place.place].flatMap((parts) =>
        namesIn(join(place.root, ...parts), "folders").flatMap((name) => {
          if (seen.has(name)) return [];
          seen.add(name);
          return [{ place: place.place, name, root: place.root, parts: [...parts, name] }];
        }),
      );
      if (place.place !== "repo" || place.noClaude) return own;
      const claudes = pagesBelow(join(place.root, ...CLAUDES)).flatMap((page): Found[] => {
        const file = [...CLAUDES, ...page];
        const name = claudeName(join(place.root, ...file)) ?? page.at(-1)!.replace(/\.md$/, "");
        if (seen.has(name)) return [];
        seen.add(name);
        return [{ place: "repo", name, root: place.root, parts: file.slice(0, -1), file }];
      });
      return [...own, ...claudes];
    });
    return [...plugins, ...own];
  }

  private loadOrNull(at: Found): Agent | null {
    try {
      return this.load(at);
    } catch {
      return null;
    }
  }

  /** Null = no agent file there. Throws when it can't be used. */
  private load(at: Found): Agent | null {
    return once(`agent:${at.place}:${at.name}:${join(at.root, ...(at.file ?? at.parts))}`, () => this.loadNow(at));
  }
  private loadNow(at: Found): Agent | null {
    const folder = join(at.root, ...at.parts);
    const file = at.file ?? [...at.parts, AGENT_FILE];
    const text = readText(join(at.root, ...file));
    if (text === null) return null;
    pathInside(at.root, file); // a link to somewhere else is not this repo's agent
    if (!NAME.test(at.name)) throw new UnreadableFile(at.file ? "It needs a name with small letters, numbers and dashes, like report-expert." : "Its folder needs a name with small letters, numbers and dashes, like report-expert.");
    const { values, body } = readFrontMatter(text);
    const problems: string[] = at.from ? [] : at.file ? ["This agent is written for Claude Code. Change it in your editor, it can't be saved here."] : [];
    const one = (key: string) => {
      const v = values.get(key);
      return v === undefined ? undefined : Array.isArray(v) ? v.join(", ") : v;
    };
    const many = (key: string) => {
      const v = values.get(key);
      return v === undefined ? [] : Array.isArray(v) ? v : v.split(",").map((s) => s.trim()).filter(Boolean);
    };
    const description = one("description");
    if (!description) throw new UnreadableFile('It has no "description" line at the top. Add one that says what the agent is for.');
    if (body.trim() === "") throw new UnreadableFile("It says nothing about how the agent works. Write that below the part at the top.");

    const uses = new Set<AgentUse>();
    if (!values.has("tools") && at.file) for (const use of ["read", "change", "commands", "web"] as const) uses.add(use);
    else if (!values.has("tools")) {
      uses.add("read");
      problems.push('There is no "tools" line, so it may only read files.');
    }
    for (const tool of many("tools")) {
      const use = TOOL_USE.get(tool.replace(/\(.*$/, "").toLowerCase());
      if (use) {
        uses.add(use);
        if (tool.includes("(")) problems.push(`"${tool}" in the tools line is more than can be set here: it may ${USE_WORDS[use]} without that limit. Add a guardrail for what it must not do.`);
      }
      else if (!NO_USE.has(tool.toLowerCase())) problems.push(`"${tool}" in the tools line is not known and is left out.`);
    }
    const wantedModel = one("model") ?? null;
    const model = wantedModel === null || wantedModel === "inherit" ? null : wantedModel;
    const knownModel = model === null || isModel(model);
    if (!knownModel) problems.push(`The model "${model}" is not known, so the chat's model is used.`);

    const guards = (key: "never" | "ask") => {
      const v = values.get(key);
      const texts = v === undefined ? [] : Array.isArray(v) ? v : [v];
      // Left out in silence it would protect nothing, so the whole file waits until it is fixed.
      return texts.map((t) => {
        try {
          return readRule(t).text;
        } catch (err) {
          throw err instanceof RuleError ? new UnreadableFile(`Its guardrail "${t}" can't be read. ${err.message}`) : err;
        }
      });
    };
    for (const key of values.keys()) if (!KEYS.has(key) && !(at.file && key === "color")) problems.push(`The line "${key}" at the top is not known here and does nothing. It stays in the file.`);
    const called = one("name");
    if (called !== undefined && called !== at.name && !at.file) problems.push(`The file says its name is "${called}", but its folder is called ${at.name}. The folder's name counts.`);
    const always = many("always_read").map((p) => p.replace(/^(\.\/)?context\//, ""));
    const context: ContextFile[] = [];
    for (const name of at.file ? [] : namesIn(join(folder, "context"), "files")) {
      if (!CONTEXT_NAME.test(name)) continue;
      try {
        pathInside(at.root, [...at.parts, "context", name]);
        context.push({ name, always: always.includes(name), text: readText(join(folder, "context", name)) ?? "" });
      } catch (err) {
        problems.push(`context/${name} is left out. ${whyBroken(err)}`);
      }
    }
    for (const name of always) if (!context.some((c) => c.name === name)) problems.push(`context/${name} should always be read, but it is not there.`);
    // A file that says nothing about helpers may start every agent; none of them may more than it does itself.
    const helpers = values.has("helpers") ? many("helpers").filter((h) => h !== "none") : at.name === RULE_WRITER ? [] : [EVERY];
    return {
      place: at.place,
      name: at.name,
      title: titleOf(at.name),
      folder: at.from ?? tilde(at.file ? join(at.root, ...at.file) : folder),
      version: versionOf(text, ...context.flatMap((c) => [c.name, c.text])),
      description,
      instructions: body.trimEnd(),
      uses: USES.filter((u) => uses.has(u)),
      helpers: helpers.filter((h) => NAME.test(h)),
      ...(values.has("helpers") && helpers.length === 0 ? { alone: true } : {}),
      model: knownModel ? model : null,
      context,
      never: guards("never"),
      ask: guards("ask"),
      skills: many("skills"),
      stopForOk: one("stop_for_ok") || null,
      problems,
    };
  }
}

/** Claude Code goes by the name in the file. */
function claudeName(path: string): string | null {
  try {
    const name = readFrontMatter(readText(path) ?? "").values.get("name");
    return typeof name === "string" && NAME.test(name) ? name : null;
  } catch {
    return null;
  }
}

const notFound = () => new AppError("not_found", "This agent is not there any more. It may have been removed or renamed. Pick another one from the list.");

function whyBroken(err: unknown): string {
  if (err instanceof FrontMatterError || err instanceof UnreadableFile || err instanceof AppError) return err.message;
  console.error("agent file could not be read", err);
  return "It could not be read.";
}

function homeOf({ place, root }: Place): readonly string[] {
  return FOLDERS[place].find((parts) => isFolder(join(root, ...parts))) ?? FOLDERS[place][0]!;
}

/** One that takes the place of a built-in agent says how the team works; what the built-in one knows about that kind of work comes along, below its own pages. */
const withKnowHow = (name: string, own: ContextFile[]): ContextFile[] => [...own, ...(BUILTIN_AGENTS.find((a) => a.name === name)?.context ?? []).filter((c) => !own.some((o) => o.name.toLowerCase() === c.name.toLowerCase()))];
const copyOf = ({ name, title, folder, description, instructions, uses, model, context, never, ask, skills, stopForOk, alone }: Agent): Omit<HelperSnapshot, "helpers"> & { helpers: [] } => ({ name, title, folder, description, instructions, uses, model, context: withKnowHow(name, context), never, ask, skills, stopForOk, ...(alone ? { alone } : {}), helpers: [] });

function agentText(before: string, name: string, f: AgentFields): string {
  const always = f.context.filter((c) => c.always).map((c) => `context/${c.name}`);
  return writeFrontMatter(
    before,
    {
      name,
      description: f.description,
      tools: f.uses.flatMap((u) => USE_TOOLS[u]),
      helpers: f.helpers,
      model: f.model,
      never: f.never.length > 0 ? f.never : null,
      ask: f.ask.length > 0 ? f.ask : null,
      skills: f.skills.length > 0 ? f.skills : null,
      stop_for_ok: f.stopForOk,
      always_read: always.length > 0 ? always : null,
    },
    f.instructions,
  );
}

const bad = (message: string) => new AppError("bad_request", message);

export function checkFields(given: unknown): AgentFields {
  const f = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  const unreadable = bad("The page sent something the server could not read. Reload the page and try again.");
  const texts = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== "string")) throw unreadable;
    return [...new Set(v as string[])];
  };
  if (typeof f.description !== "string" || typeof f.instructions !== "string" || !(f.model === null || typeof f.model === "string") || !Array.isArray(f.context)) throw unreadable;
  const description = f.description.replace(/\s+/g, " ").trim();
  if (description === "") throw bad("Write what to use this agent for.");
  if (description.length > 500) throw bad("Keep the line about what to use it for under 500 letters.");
  if (f.instructions.trim() === "") throw bad("Write how this agent works.");
  if (f.instructions.trimStart().startsWith("---")) throw bad('Start "How it works" with words, not with a line of dashes.');
  const uses = texts(f.uses);
  if (uses.some((u) => !USES.includes(u as AgentUse))) throw unreadable;
  const helpers = texts(f.helpers);
  if (helpers.some((h) => !NAME.test(h))) throw unreadable;
  if (f.model !== null && !isModel(f.model)) throw bad("Pick a model from the list.");
  const context = (f.context as Record<string, unknown>[]).map((c) => {
    if (typeof c?.name !== "string" || typeof c.text !== "string" || typeof c.always !== "boolean") throw unreadable;
    if (!CONTEXT_NAME.test(c.name)) throw bad(`"${c.name.slice(0, 80)}" can't be the name of a file. Use letters, numbers and dashes and end with .md, for example examples.md.`);
    return { name: c.name, always: c.always, text: c.text };
  });
  if (new Set(context.map((c) => c.name.toLowerCase())).size !== context.length) throw bad("Two context files have the same name. Give one another name.");
  if (context.length > 50) throw bad("Keep it to 50 context files.");
  const guards = (v: unknown) =>
    texts(v).map((t) => {
      try {
        return readRule(t).text;
      } catch (err) {
        throw err instanceof RuleError ? bad(`The guardrail "${t}" can't be read. ${err.message}`) : err;
      }
    });
  const skills = texts(f.skills);
  if (skills.some((s) => !/^[\w.-]{1,80}$/.test(s)) || !(f.stopForOk === null || typeof f.stopForOk === "string")) throw unreadable;
  const stopForOk = (f.stopForOk as string | null)?.replace(/\s+/g, " ").trim() || null;
  if (stopForOk !== null && stopForOk.length > 500) throw bad("Keep the line about when it stops for your OK under 500 letters.");
  return { skills, stopForOk, never: guards(f.never), ask: guards(f.ask), description, instructions: f.instructions, uses: uses as AgentUse[], helpers, model: f.model, context };
}
