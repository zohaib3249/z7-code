import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { titleOf } from "../../../shared/agentName.ts";
import { AppError } from "../lib/errors.ts";
import { once } from "../lib/once.ts";
import { FILE, type RepoMap } from "../rules/repoMap.ts";
import { below, type ForFiles, linesAbout, ruleMatches } from "../rules/rules.ts";
import { pathInside, namesIn, readText, UnreadableFile, writeText } from "./files.ts";
import { FrontMatterError, readFrontMatter, writeFrontMatter } from "./frontMatter.ts";
import { tilde, type Place, type Places } from "./places.ts";
import type { SkillList, SkillRow } from "./types.ts";

export const SKILL_FILE = "SKILL.md";
/** The plugin's name for Claude; its skills are called `z7:<name>` there. */
export const SKILLS_AS = "z7";
const NAME = /^[A-Za-z0-9][\w-]{0,79}$/;
/** What is taken along beside the SKILL.md, together. */
const MAX_BYTES = 5_000_000;
const MAX_FILES = 200;
/** With more, a skill is read each time. */
const MOST_FOLDERS = 50;
const TOO_MUCH = "Its folder holds too much to take along, so agents read its other files where they are.";
/** What Claude is told at the top of a skill. Anything else could start programs or allow tools by itself. */
const GIVEN = ["name", "description", "when_to_use"];
/** Which files it is about. The app looks at that; Claude would hide the skill until one of them is opened. */
const FILES = ["files", "paths"];

const FOLDERS: Record<Place["place"], readonly (readonly string[])[]> = {
  computer: [["skills"]],
  team: [["global", "skills"], ["skills"]],
  teamRepo: [["skills"]],
  repo: [[".code", "skills"], [".claude", "skills"]],
};

/** Skills of the plugins that are on. `parts` = where each lies below `root`. */
export interface InstalledSkills {
  sources(): { title: string; root: string; skills: { name: string; parts: string[] }[] }[];
}

export interface Skill extends SkillRow {
  folder: string;
  /** Its plugin's folder. */
  root?: string;
  text: string;
  /** The other files in its folder, below it. */
  files: string[];
  /** It lies in `.claude`, so Claude Code has it by itself once the user lets it use that folder. */
  claude?: boolean;
}

/** Skills of the team rules repo, of this computer and of a repo's own `.code/skills` and `.claude/skills`. Of the shared ones a repo gets those its `repo.yml` lists. */
export class SkillFiles {
  private readonly places: Places;
  private readonly installed: InstalledSkills;
  private readonly repoMap: Pick<RepoMap, "factsIn">;
  /** What was read of each, with how its folders and its file were then: hundreds are asked for again and again. */
  private readonly known = new Map<string, { stamp: string; folders: string[]; skill: Skill }>();

  constructor(places: Places, repoMap: Pick<RepoMap, "factsIn">, installed: InstalledSkills = { sources: () => [] }) {
    this.places = places;
    this.installed = installed;
    this.repoMap = repoMap;
  }

  list(projectId: string | null): SkillList {
    const { skills, broken } = this.load(projectId);
    return { skills: skills.map(({ folder: _, text: __, files: ___, claude: ____, root: _____, ...row }) => row), broken };
  }

  /** The ones that count, the winning one of each name. */
  used(projectId: string | null): Skill[] {
    return this.load(projectId).skills.filter((s) => s.used);
  }

  /** The skills about files that are about to change: by their `files:` line, or because their steps name the file. `part` = a repo inside the chat's own: its own skills only. The Skill tool does not have them, so they are read. */
  forFiles(projectId: string | null, base: string, paths: readonly string[], part = false, byItself = false): (ForFiles & { name: string })[] {
    const inside = below(base, paths);
    if (inside.length === 0) return [];
    return this.used(projectId).filter((s) => !part || s.place === "repo" || s.place === "teamRepo").flatMap((s) => {
      const { values, body } = readFrontMatter(s.text);
      const files = filesOf(values);
      const sure = inside.some((p) => ruleMatches({ when: "files", files }, p));
      // One from a plugin was not written for this repo: a name in it is an example.
      if (!sure && (s.root !== undefined || linesAbout(body, inside).length === 0)) return [];
      const path = join(s.folder, SKILL_FILE);
      const open = part ? path : `the skill ${calledAs(s, byItself)} with the Skill tool`;
      return [{ name: s.name, key: `skill:${s.name}|${s.text}`, opened: part ? path : `skill:${s.name}`, title: titleOf(s.name), text: sure ? `There is a skill for changing this file. Open ${open} and follow it: ${s.description}` : `A skill names this file. If your change is of that kind, open ${open} first: ${s.description}`, ...(sure ? { must: { name: s.name, open, path } } : {}) }];
    });
  }

  /** The skills a task is about, going by its words: their own name is in it, or a file they are for. The likeliest first. */
  forTask(projectId: string | null, text: string): { name: string; description: string; why: string }[] {
    const said = wordsOf(text);
    const files = text.match(/[\w.@-]+(?:\/[\w.@[\]-]+)*\.\w{1,8}\b/g) ?? [];
    return this.used(projectId)
      .flatMap((s) => {
        const file = files.find((f) => ruleMatches({ when: "files", files: filesOf(readFrontMatter(s.text).values) }, f));
        const name = wordsOf(s.name);
        if (file === undefined && (name.length === 0 || !name.every((w) => said.some((o) => sameWord(w, o))))) return [];
        return [{ name: s.name, description: s.description, why: file === undefined ? `the task speaks of “${s.name.replace(/[-_]+/g, " ")}”` : `it is for files like ${file}`, sure: file === undefined ? name.length : 100 }];
      })
      .sort((a, b) => b.sure - a.sure)
      .slice(0, MOST_NAMED)
      .map(({ sure: _, ...s }) => s);
  }

  /**
   * A folder Claude Code loads as a plugin, with a copy of each skill. A copy, so nothing else of the place comes along
   * and a chat's answer is never made from half a change. Null = no skills. Same skills = same folder.
   */
  plugin(projectId: string | null, copies: string, /** Claude Code loads `.claude` of the repo. */ byItself = false): string | null {
    const skills = this.used(projectId).filter((s) => !byItself || !s.claude);
    if (skills.length === 0) return null;
    const hash = createHash("sha256");
    for (const s of skills) {
      hash.update(`${s.name}\0${s.folder}\0${s.text}\0`);
      for (const f of s.files) hash.update(`${f}\0`).update(readFileSync(join(s.folder, f)));
    }
    const to = join(copies, hash.digest("hex").slice(0, 24));
    if (existsSync(to)) return to;
    const temp = `${to}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      mkdirSync(join(temp, ".claude-plugin"), { recursive: true });
      writeText(join(temp, ".claude-plugin/plugin.json"), JSON.stringify({ name: SKILLS_AS, version: "1.0.0", description: "Skills of the user" }));
      for (const s of skills) {
        const at = join(temp, "skills", s.name);
        mkdirSync(at, { recursive: true });
        writeText(join(at, SKILL_FILE), forClaude(s));
        for (const f of s.files) {
          mkdirSync(dirname(join(at, f)), { recursive: true });
          cpSync(join(s.folder, f), join(at, f));
        }
      }
      renameSync(temp, to);
    } catch (err) {
      rmSync(temp, { recursive: true, force: true });
      if (!existsSync(to)) throw err; // else: made by another chat meanwhile
    }
    return to;
  }

  private load(projectId: string | null): { skills: Skill[]; broken: SkillList["broken"] } {
    const skills: Skill[] = [];
    const broken: SkillList["broken"] = [];
    const places = this.places.all(projectId);
    const own = places.find((p) => p.place === "teamRepo")?.root;
    const facts = own === undefined ? null : this.repoMap.factsIn(own);
    /** Null = nothing says which, so all of them. */
    const names = facts === null || typeof facts === "string" ? null : facts.skills;
    const seen = new Set<string>();
    /** All of one name so far. */
    const named = new Map<string, Skill[]>();
    const add = (skill: Skill) => {
      skills.push(skill);
      named.set(skill.name, [...(named.get(skill.name) ?? []), skill]);
    };
    for (const { place, root, noClaude } of places) {
      if (place === "computer") {
        for (const { title, root: at, skills: some } of this.installed.sources()) {
          for (const { name, parts } of some) {
            if (named.has(name) || once(`skill?${root}/${name}`, () => existsSync(join(root, "skills", name, SKILL_FILE)))) continue;
            try {
              add({ ...this.skillAt(place, at, parts, name), plugin: title, root: at });
            } catch (err) {
              broken.push({ place, path: `${name} (${title})`, why: whyBroken(err) });
            }
          }
        }
      }
      for (const parts of FOLDERS[place]) {
        if (noClaude && parts[0] === ".claude") continue;
        const at = join(root, ...parts);
        // Agents live beside the skills in the team's repo.
        for (const name of once(`skills:${at}`, () => namesIn(at, "folders").filter((n) => existsSync(join(at, n, SKILL_FILE))))) {
          const folder = join(at, name);
          if (place === "team" || place === "teamRepo") seen.add(name);
          const listed = place === "team" && names !== null ? names.includes(name) : null;
          try {
            const skill = this.skillAt(place, root, [...parts, name], name);
            const same = named.get(name) ?? [];
            if (same.some((s) => s.place === place)) continue;
            if (listed !== false) for (const s of same) s.used = false;
            add({ ...skill, listed, used: listed !== false, ...(parts[0] === ".claude" ? { claude: true } : {}) });
          } catch (err) {
            if (listed !== false) broken.push({ place, path: tilde(join(folder, SKILL_FILE)), why: whyBroken(err) });
          }
        }
      }
    }
    const missing = names?.filter((n) => !seen.has(n)) ?? [];
    const why = typeof facts === "string" ? `${facts} Until that is fixed this repo gets all shared skills.` : missing.length > 0 ? `It lists ${missing.map((n) => `"${n}"`).join(", ")} under "skills", but there is no shared skill with ${missing.length === 1 ? "that name" : "those names"}. Correct the name there, or take it out.` : null;
    if (why !== null) broken.push({ place: "teamRepo", path: tilde(join(own!, FILE)), why });
    return { skills, broken };
  }

  /** As it was read before, when neither its file nor what lies in its folders is another one since. */
  private skillAt(place: Place["place"], root: string, parts: readonly string[], name: string): Skill {
    const folder = join(root, ...parts);
    const key = `${place}:${root}:${parts.join("/")}`;
    return once(`skill:${key}`, () => {
      const known = this.known.get(key);
      if (known && known.stamp === stampOf(folder, known.folders)) return known.skill;
      this.known.delete(key);
      const folders = foldersIn(folder);
      // Before it is read: a change on the way is seen the next time.
      const stamp = folders === null ? null : stampOf(folder, folders);
      const skill = this.read(place, root, parts, name);
      if (folders !== null && stamp !== null) this.known.set(key, { stamp, folders, skill });
      return skill;
    });
  }

  private read(place: Place["place"], root: string, parts: readonly string[], name: string): Skill {
    if (!NAME.test(name)) throw new UnreadableFile("Its folder needs a name with letters, numbers and dashes, like add-a-page.");
    const folder = pathInside(root, parts);
    pathInside(root, [...parts, SKILL_FILE]);
    const text = readText(join(folder, SKILL_FILE)) ?? "";
    const { values, body } = readFrontMatter(text);
    const description = values.get("description");
    if (typeof description !== "string" || description === "") throw new UnreadableFile('It has no "description" line at the top. Claude reads that line to know when to use it.');
    if (body.trim() === "") throw new UnreadableFile("It has no steps. Write them below the part at the top.");
    const problems: string[] = [];
    const left = [...values.keys()].filter((k) => !GIVEN.includes(k) && !FILES.includes(k));
    if (left.length > 0) problems.push(`Not used: ${left.map((k) => `"${k}"`).join(", ")}. What agents may use is set on the Agents and Guardrails pages.`);
    const files = filesIn(folder);
    if (files === null) problems.push(TOO_MUCH);
    return { place, name, description, used: true, listed: null, file: tilde(join(folder, SKILL_FILE)), problems, folder, text, files: files ?? [] };
  }
}

/** How a skill's file and folders are now. A link can lead to something else at any time, so with one it is always read: null. */
function stampOf(folder: string, folders: readonly string[]): string | null {
  const file = lstatSync(join(folder, SKILL_FILE), { throwIfNoEntry: false });
  if (!file?.isFile()) return null;
  const out = [`${file.ino}:${file.size}:${file.ctimeMs}`];
  for (const at of folders) {
    const is = lstatSync(at, { throwIfNoEntry: false });
    if (!is?.isDirectory()) return null;
    out.push(`${is.ino}:${is.ctimeMs}`);
  }
  return out.join(" ");
}
/** Its folder and those below that `filesIn` looks into. Null = too many to look at each time, or they can't be read. */
function foldersIn(folder: string): string[] | null {
  const out = [folder];
  try {
    for (let i = 0; i < out.length; i++) {
      for (const e of readdirSync(out[i]!, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "__pycache__") out.push(join(out[i]!, e.name));
      if (out.length > MOST_FOLDERS) return null;
    }
  } catch {
    return null;
  }
  return out;
}

const filesOf = (values: ReadonlyMap<string, string | string[]>) => FILES.flatMap((k) => values.get(k) ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);

/** More than a few names would be a list again. */
const MOST_NAMED = 3;
const SMALL = new Set(["a", "an", "the", "to", "of", "in", "on", "for", "and", "or", "with", "our", "how", "my"]);
const wordsOf = (text: string) => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u))].filter((w) => w.length > 1 && !SMALL.has(w));
/** "columns" and "column", "adding" and "add". */
const sameWord = (a: string, b: string) => a === b || ["s", "es", "ed", "ing"].some((end) => a + end === b || b + end === a);

/** Its name for the Skill tool. */
export const calledAs = ({ name, claude }: Pick<Skill, "name" | "claude">, byItself: boolean): string => (claude && byItself ? name : `${SKILLS_AS}:${name}`);

/** The skill as an agent gets it: it can't run anything while it opens, and knows where its paths start. */
function forClaude({ name, text, folder, root, problems }: Skill): string {
  const { values, body } = readFrontMatter(text);
  const top = writeFrontMatter(text, Object.fromEntries([...values.keys()].filter((k) => !GIVEN.includes(k)).map((k) => [k, null])), stepsOf({ body: root === undefined ? body : body.replaceAll("${CLAUDE_PLUGIN_ROOT}", root), folder, bare: problems.includes(TOO_MUCH) }));
  return writeFrontMatter(top, { name });
}

/** `bare` = its other files did not come along. */
const stepsOf = ({ body, folder, bare }: { body: string; folder: string; bare: boolean }) => `${body.replaceAll("${CLAUDE_SKILL_DIR}", folder).replaceAll("!`", "! `").replace(/^(\s*)```!/gm, "$1```").trimEnd()}\n\nPaths in these steps that ${bare ? "are not full" : "start with ../"} begin at ${folder}.\n`;

/** Null = too much. Links are left out: they may lead anywhere. */
function filesIn(folder: string): string[] | null {
  const out: string[] = [];
  let bytes = 0;
  const walk = (at: string): boolean =>
    readdirSync(at).every((name) => {
      const path = join(at, name);
      const kind = lstatSync(path);
      if (name.startsWith(".") || kind.isSymbolicLink() || (at === folder && name === SKILL_FILE)) return true;
      if (kind.isDirectory()) return name === "node_modules" || name === "__pycache__" || walk(path);
      if (!kind.isFile()) return true;
      bytes += statSync(path).size;
      out.push(relative(folder, path));
      return bytes <= MAX_BYTES && out.length <= MAX_FILES;
    });
  return walk(folder) ? out.sort() : null;
}

function whyBroken(err: unknown): string {
  if (err instanceof FrontMatterError || err instanceof UnreadableFile || err instanceof AppError) return err.message;
  console.error("skill file could not be read", err);
  return "It could not be read.";
}
