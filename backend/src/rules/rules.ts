import { existsSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, matchesGlob, relative } from "node:path";
import { titleOf as titleOfName } from "../../../shared/agentName.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { once } from "../lib/once.ts";
import { namesIn, pagesBelow, pathInside, readText, secretNote, UnreadableFile, versionOf, writeText } from "../skills/files.ts";
import { FrontMatterError, readFrontMatter, writeFrontMatter } from "../skills/frontMatter.ts";
import { tilde, type Place, type Places } from "../skills/places.ts";
import { readPageList, type PageLine } from "./pageList.ts";
import type { RuleFields, RuleFile, RuleList, RuleRef, RuleRow, RuleSaved, RuleWhen } from "./types.ts";

/** In every message's view; longer ones are only named, or they would crowd out the work. */
export const MAX_ALWAYS = 40_000;
export const MAX_ALWAYS_TOGETHER = 100_000;
/** Without a repo nearly every message is no work on code: longer rules are only named there. */
export const MAX_WITHOUT_REPO = 1_500;

const FILE_NAME = /^[A-Za-z0-9][\w-]{0,60}\.md$/;
const WHENS: readonly RuleWhen[] = ["always", "ui", "tests", "files", "needed"];

/** The folders with rule files in each place, and how deep they are known. */
const FOLDERS: Record<Place["place"], { at: readonly string[]; under: readonly (readonly string[])[] }> = {
  computer: { at: ["rules"], under: [[]] },
  team: { at: ["global", "rules"], under: [[]] },
  teamRepo: { at: [], under: [[]] },
  repo: { at: [".code"], under: [[], ["rules"], ["docs"]] },
};

/** When a file is read if it says nothing itself. */
function usual({ place, path }: RuleRef): RuleWhen {
  const name = basename(path);
  // Of a repo's pages only what never to do is a rule. The others are named and opened when they fit.
  if (place === "teamRepo") return name === "rules.md" ? "always" : "needed";
  if (path.startsWith("docs/")) return "needed";
  if (path.startsWith("rules/")) return name === "ui.md" ? "ui" : name === "tests.md" ? "tests" : "always";
  return "always";
}

/** It explains the repo instead of saying what to do. */
export const isPage = ({ place, path }: RuleRef): boolean => (place === "teamRepo" && path !== "rules.md") || path.startsWith("docs/");

const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html?)$/i;
const TEST_FILE = /(^|\/)(tests?|__tests__|e2e|specs?)\/|[._](test|spec)\.\w+$|(^|\/)(test_[^/]*|conftest)\.py$/i;

/** `path` = below the repo. */
export function ruleMatches(rule: Pick<RuleFields, "when" | "files">, path: string): boolean {
  if (rule.when === "ui") return UI_FILE.test(path) && !TEST_FILE.test(path);
  if (rule.when === "tests") return TEST_FILE.test(path);
  if (rule.when !== "files") return false;
  return rule.files.some((given) => {
    const p = given.replace(/^\.?\//, "");
    if (!p.includes("/")) return matchesGlob(path, `**/${p}`) || matchesGlob(path, `**/${p}/**`);
    return matchesGlob(path, p) || matchesGlob(path, `${p.replace(/\/+$/, "")}/**`);
  });
}

interface Found extends RuleRef {
  /** Links that leave it are refused. */
  root: string;
  parts: readonly string[];
}

/** Rule files: what agents are told, and when. */
export class Rules {
  private readonly places: Places;
  private readonly changes: Changes;

  constructor(places: Places, changes: Changes) {
    this.places = places;
    this.changes = changes;
  }

  list(projectId: string | null): RuleList {
    const loaded = this.find(projectId).map((at) => {
      try {
        return { at, rule: this.load(at), broken: null };
      } catch (err) {
        return { at, rule: null, broken: whyBroken(err) };
      }
    });
    const shown = inView(loaded.flatMap((l) => (l.rule && l.rule.place !== "also" ? [l.rule] : [])));
    const rules = loaded.map(({ at, rule, broken }): RuleRow => {
      const { place, path } = at;
      if (!rule) return { place, path, title: titleOf(path), when: usual(at), files: [], about: null, broken, tooLong: false };
      return { place, path, title: rule.title, when: rule.when, files: rule.files, about: rule.about, broken: null, tooLong: place !== "also" && rule.when === "always" && !shown.includes(rule) };
    });
    return { rules, note: this.places.teamMissing(), everyRepo: this.places.everyRepo().place === "team" ? "team" : "computer" };
  }

  /** Where a file is or would be, for the user. */
  whereIs(projectId: string | null, ref: RuleRef): string {
    const at = target(this.places.get(projectId, ref.place as Place["place"]), ref);
    return tilde(join(at.root, ...at.parts));
  }

  /** How many rule files hold in this repo; pages that only explain are not rules. */
  count(projectId: string | null): number {
    return this.list(projectId).rules.filter((r) => r.broken === null && !isPage(r)).length;
  }

  get(projectId: string | null, ref: RuleRef): RuleFile {
    const at = this.find(projectId).find((f) => f.place === ref.place && f.path === ref.path);
    let rule: RuleFile | null;
    try {
      rule = at ? this.load(at) : null;
    } catch (err) {
      throw new AppError("conflict", `This file can't be used. ${whyBroken(err)}`);
    }
    if (!rule) throw new AppError("not_found", "This file is not there any more. It may have been removed or renamed. Pick another one from the list.");
    return rule;
  }

  /** `version` = what the page had opened, null = a new file. A file that changed meanwhile is never written over. */
  async save(projectId: string | null, ref: RuleRef, given: unknown, version: string | null): Promise<RuleSaved> {
    if (ref.place === "also") throw new AppError("bad_request", "This file belongs to Claude Code. Change it in your editor.");
    const place = this.places.get(projectId, ref.place);
    const at = target(place, ref);
    const fields = checkFields(given);
    const path = pathInside(at.root, at.parts);
    if (version === null) {
      if (existsSync(path)) throw new AppError("conflict", `There is already a file called ${basename(ref.path)} there. Pick another name.`);
    } else {
      let now: RuleFile | null;
      try {
        now = this.load(at);
      } catch (err) {
        throw new AppError("conflict", `The file changed since you opened it and can't be read now, so nothing was saved. ${whyBroken(err)}`);
      }
      if (now?.version !== version) return { saved: false, theirs: now };
    }
    const before = readText(path) ?? "";
    // Only said in the file when it differs from what holds anyway, so a plain file stays plain.
    const says = readFrontMatter(before).values.has("read") || fields.when !== usual(ref);
    writeText(path, writeFrontMatter(before, { read: says ? fields.when : null, files: fields.when === "files" ? fields.files : null, paths: null, about: fields.when === "needed" && fields.about !== listed(at)?.when ? fields.about : null }, fields.text));
    this.changes.tell("rules");
    const secret = secretNote(readText(path) ?? "", basename(ref.path));
    return { saved: true, rule: this.load(at)!, notes: [...(secret ? [secret] : []), ...(await this.places.afterSaving(place))] };
  }

  remove(projectId: string | null, ref: RuleRef, version: string): { removed: boolean; theirs: RuleFile | null } {
    if (ref.place === "also") throw new AppError("bad_request", "This file belongs to Claude Code. Remove it in your editor.");
    const at = target(this.places.get(projectId, ref.place), ref);
    const now = this.get(projectId, ref);
    if (now.version !== version) return { removed: false, theirs: now };
    rmSync(pathInside(at.root, at.parts));
    this.changes.tell("rules");
    return { removed: true, theirs: null };
  }

  /** The files that count here, in the order they are told, and if each is in view from the start. */
  told(projectId: string | null): ToldRule[] {
    const all = this.usable(projectId);
    const shown = inView(all);
    return all.map((r) => ({ ...r, inView: shown.includes(r), holds: listed({ place: r.place, path: r.path, root: r.root })?.holds ?? null }));
  }

  /** What an agent in this repo is told before it starts, and the folders it may open for the rest. `onlyAlways` = no pages and nothing about files. */
  forAgents(projectId: string | null, onlyAlways = false, /** What the repo has for Claude Code. `byItself` = it loads that itself; `base` = the chat's folder. */ claude: { byItself: boolean; base?: string | null } = { byItself: false }): { text: string; readFolders: string[] } {
    const all = this.usable(projectId, claude.base).filter((r) => (!onlyAlways || r.when === "always") && !(claude.byItself && r.place === "also" && r.when === "always"));
    if (all.length === 0) return { text: "", readFolders: [] };
    const shown = inView(all).filter((r) => !onlyAlways || r.text.length <= MAX_WITHOUT_REPO);
    const line = (r: Loaded, why: string) => `- ${r.full}: ${why}`;
    const first = all.filter((r) => r.when === "always" && !shown.includes(r));
    const files = all.filter((r) => r.when === "ui" || r.when === "tests" || r.when === "files");
    const later = all.filter((r) => r.when === "needed");
    const parts = [onlyAlways ? "# Rules\nFollow all of them, also where you would do it another way by habit. Where two disagree, the later one wins." : HOW_THEY_HOLD];
    const of = all.find((r) => r.place === "teamRepo")?.root ?? all.find((r) => r.place === "repo")?.root ?? all.find((r) => r.place === "also")?.root;
    for (const own of [false, true]) {
      const some = shown.filter((r) => isOwn(r) === own);
      if (some.length > 0) parts.push(own ? `## Only for this repo, ${basename(of!)}` : "## For every repo");
      for (const r of some) parts.push(`<rules file="${tilde(r.full)}">\n${r.text.trim()}\n</rules>`);
    }
    if (shown.some((r) => r.place === "also" && /(^|\s)@[\w~./-]+\.\w+/m.test(r.text))) parts.push("In CLAUDE.md a name with @ in front is a file that belongs to it, from the folder of that file. Read it before you start.");
    if (first.length > 0) parts.push(`${onlyAlways ? "These are for work on code. Read them before you change something in a repo or say how it should be done there, not for anything else:" : "Read these before you start:"}\n${first.map((r) => line(r, r.title)).join("\n")}`);
    if (files.length > 0) parts.push(`Read these before you change such files:\n${files.map((r) => line(r, r.when === "ui" ? "UI files" : r.when === "tests" ? "tests" : r.files.join(", "))).join("\n")}`);
    for (const folder of new Set(later.map((r) => dirname(r.full)))) parts.push(`${PAGES} ${folder}\nNot in view. Open the ones that belong to the task before you plan or change anything, and read them whole:\n${later.filter((r) => dirname(r.full) === folder).map((r) => `- ${basename(r.full)}: ${pageFor(r)}`).join("\n")}`);
    const outside = [...first, ...files, ...later];
    // The pages of a repo name each other and the ones for every repo, so all of the rules repo may be read.
    const team = !onlyAlways && all.some((r) => r.place === "team" || r.place === "teamRepo") ? this.places.all(null).filter((p) => p.place === "team").map((p) => p.root) : [];
    return { text: parts.join("\n\n"), readFolders: [...new Set([...outside.map((r) => r.folder), ...team])] };
  }

  /** What is written about files that are about to change: the rules for them, and what the repo's pages say. `paths` = full; `base` = the chat's folder. `part` = a repo inside the chat's own: only what is written for it, also what is always to be followed there. */
  forFiles(projectId: string | null, base: string, paths: readonly string[], part = false, /** Claude Code hands over what is in `.claude` and each CLAUDE.md, when a file is read. */ byItself = false): ForFiles[] {
    const inside = below(base, paths);
    if (inside.length === 0) return [];
    const all = this.usable(projectId, base).filter((r) => !part || isOwn(r));
    const row = (r: Loaded, text: string): ForFiles => ({ key: `${r.full}|${r.version}`, opened: r.full, title: r.place === "teamRepo" ? `${r.title} of ${basename(r.root)}` : r.title, text, ...(byItself && r.place === "also" ? { byItself } : {}) });
    const folders = this.claudeAbove(base, inside).map((r) => row(r, `Rules for the folder ${dirname(r.path)}, from ${r.path}, for this repo only: they win over the ones for every repo. Follow them, also in what you changed already:\n${r.text.trim()}`));
    const rules = all.filter((r) => (part && r.when === "always") || inside.some((p) => ruleMatches(r, p))).map((r) => row(r, r.text.length > MAX_ALWAYS ? `Read ${r.full} now and follow it for this file.` : `Rules for this file, from ${tilde(r.full)}${isOwn(r) ? ", for this repo only: they win over the ones for every repo" : ""}. Follow them, also in what you changed already:\n${r.text.trim()}`));
    const pages = all
      .filter((r) => r.when === "needed" && isOwn(r) && !WHOLE_REPO.has(basename(r.full)))
      .map((r) => ({ r, says: linesAbout(r.text, inside) }))
      .filter(({ says }) => says.length > 0)
      .sort((a, b) => b.says.length - a.says.length)
      .slice(0, MOST_PAGES)
      .map(({ r, says }) => row(r, `The page ${r.full} says about this file:\n${says.slice(0, MOST_LINES).map((l) => (l.length > LONG_LINE ? `${l.slice(0, LONG_LINE)}…` : l)).join("\n")}\nOpen it if your change is about that.`));
    return [...rules, ...folders, ...pages];
  }

  /** Each CLAUDE.md in the folders between the repo's top and the files. */
  private claudeAbove(base: string, inside: readonly string[]): Loaded[] {
    const folders = new Set(inside.flatMap((p) => p.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"))));
    return [...folders].sort().flatMap((folder) => {
      const parts = [...folder.split("/"), "CLAUDE.md"];
      try {
        const rule = this.load({ place: "also", path: parts.join("/"), root: base, parts });
        return rule && rule.text.trim() !== "" ? [{ ...rule, title: `CLAUDE.md of ${folder}`, root: base, full: join(base, ...parts), folder: join(base, folder) }] : [];
      } catch {
        return [];
      }
    });
  }

  /** `base` = the chat's folder, for what the repo has for Claude Code: that comes with the branch. */
  private usable(projectId: string | null, base?: string | null): Loaded[] {
    return this.find(projectId, base).flatMap((at) => {
      try {
        const rule = this.load(at);
        const from = at.place === "also" ? at.parts.slice(0, -1) : FOLDERS[at.place].at;
        return rule && rule.text.trim() !== "" ? [{ ...rule, root: at.root, full: join(at.root, ...at.parts), folder: join(at.root, ...from) }] : [];
      } catch {
        return []; // the page says which and why
      }
    });
  }

  private find(projectId: string | null, base?: string | null): Found[] {
    const all = this.places.all(projectId);
    const own = all.flatMap(({ place, root }) =>
      FOLDERS[place].under.flatMap((under) => {
        const parts = [...FOLDERS[place].at, ...under];
        return namesIn(join(root, ...parts), "files").flatMap((name): Found[] => (FILE_NAME.test(name) ? [{ place, path: [...under, name].join("/"), root, parts: [...parts, name] }] : []));
      }),
    );
    const repo = all.find((p) => p.place === "repo");
    if (!repo) return own;
    const root = base && existsSync(base) ? base : repo.root;
    const also = [["CLAUDE.md"], ...(repo.noClaude ? [] : [[".claude", "CLAUDE.md"], ...pagesBelow(join(root, ".claude/rules")).map((p) => [".claude", "rules", ...p])])].filter((parts) => existsSync(join(root, ...parts)));
    return [...own, ...also.map((parts): Found => ({ place: "also", path: parts.join("/"), root, parts }))];
  }

  /** Null = not there. Throws when it can't be used. */
  private load(at: Found): RuleFile | null {
    return once(`rule:${at.place}:${join(at.root, ...at.parts)}`, () => this.loadNow(at));
  }
  private loadNow(at: Found): RuleFile | null {
    const file = join(at.root, ...at.parts);
    const text = readText(file);
    if (text === null) return null;
    pathInside(at.root, at.parts); // a link to somewhere else is not a rule of this place
    const { values, body } = readFrontMatter(text);
    const problems: string[] = [];
    const list = (key: string) => {
      const v = values.get(key);
      return v === undefined ? [] : Array.isArray(v) ? v : v.split(",").map((s) => s.trim()).filter(Boolean);
    };
    const files = [...list("files"), ...list("paths")];
    const said = values.get("read");
    let when = at.place === "also" ? (files.length > 0 ? "files" : "always") : usual(at);
    if (typeof said === "string" && WHENS.includes(said as RuleWhen)) when = said as RuleWhen;
    else if (files.length > 0) when = "files";
    else if (said !== undefined) problems.push(`"read: ${String(said).slice(0, 40)}" at the top is not known. Pick below when agents read this.`);
    if (when === "files" && files.length === 0) throw new UnreadableFile('It says "read: files" but not which files. Add a line like "files: [migrations/**]".');
    const own = values.get("about");
    const about = typeof own === "string" && own !== "" ? own : listed(at)?.when;
    const secret = secretNote(text, "this file");
    if (secret) problems.push(secret);
    if (when === "always" && at.place !== "also" && body.length > MAX_ALWAYS) problems.push("This file is too long to be in view all the time. Agents are told to open it before they start. Shorter rules work better.");
    if (body.trim() === "") problems.push("This file is empty, so agents are told nothing.");
    return { place: at.place, path: at.path, title: basename(at.path) === "CLAUDE.md" ? "CLAUDE.md" : titleOf(at.path), file: tilde(file), version: versionOf(text), when, files: when === "files" ? files : [], about: about || null, text: body, problems };
  }
}

interface Loaded extends RuleFile {
  root: string;
  full: string;
  folder: string;
}

export interface ToldRule extends Loaded {
  /** False = the agent only knows where it is. */
  inView: boolean;
  /** What is in it, from the repo's page list. */
  holds: string | null;
}

/** What an agent has to know before it changes a file. */
export interface ForFiles {
  /** Another one when the text changes. */
  key: string;
  /** The path or skill that counts as having it in view. */
  opened: string;
  title: string;
  text: string;
  /** Claude Code hands it over with the file when it is read. */
  byItself?: boolean;
  /** A skill made for changing exactly such files: whoever changes one has to have opened it. `path` = its file. */
  must?: { name: string; open: string; path: string };
}

/** Begins a list of pages that are only named. */
export const PAGES = "## Pages in";

/** They name the main files of the repo and say nothing about how to change one. */
const WHOLE_REPO = new Set(["index.md", "overview.md"]);
const HOW_THEY_HOLD = `# Rules and pages
Follow all of them, also where you would do it another way by habit. Where two disagree: what is only for this repo, its CLAUDE.md too, wins over what is for every repo; among those of one group the later one wins. A guardrail always holds. Where nothing is written, do as the code beside it does.`;
const isOwn = ({ place }: Pick<RuleRef, "place">) => place === "teamRepo" || place === "repo" || place === "also";

/** A page may name the same file often. */
const MOST_PAGES = 3;
const MOST_LINES = 3;
const LONG_LINE = 400;
export const below = (base: string, paths: readonly string[]): string[] => paths.map((p) => relative(base, p)).filter((p) => p !== "" && !p.startsWith("..") && !isAbsolute(p));
/** The lines that name one of the files. Pages leave out the first folders, so a name with one folder is enough; without any it could be another file. */
export function linesAbout(text: string, files: readonly string[]): string[] {
  return text.split("\n").filter((l) => (l.match(/[\w.[\]-]+(?:\/[\w.[\]-]+)+/g) ?? []).some((name) => /\.\w+$/.test(name) && files.some((f) => `/${f}`.endsWith(`/${name}`)))).map((l) => l.trim());
}

/** Its row in the repo's `index.md`. */
const listed = ({ place, path, root }: Pick<Found, "place" | "path" | "root">): PageLine | undefined => (place === "teamRepo" ? once(`pages:${root}`, () => readPageList(join(root, "index.md"))).get(path) : undefined);

/** When to open it, in a line. */
function pageFor(r: Loaded): string {
  if (r.place !== "teamRepo") return r.about ?? r.title;
  if (r.path === "index.md") return "the list of these pages, and which one answers which question";
  // The list says "always, first" for the ones that explain the repo.
  return r.about === null || /^(always|same)\b/i.test(r.about) ? (listed(r)?.holds ?? r.about ?? r.title) : r.about;
}

/** Which "always" files fit. The most specific ones first: they matter most. */
function inView<T extends Pick<RuleFile, "when" | "text">>(rules: readonly T[]): T[] {
  let left = MAX_ALWAYS_TOGETHER;
  const fits = new Set<T>();
  for (const r of [...rules].reverse()) {
    if (r.when !== "always" || r.text.length > MAX_ALWAYS || r.text.length > left) continue;
    left -= r.text.length;
    fits.add(r);
  }
  return rules.filter((r) => fits.has(r));
}

function target({ place, root }: Place, ref: RuleRef): Found {
  const bits = ref.path.split("/");
  const name = bits.at(-1)!;
  const under = bits.slice(0, -1).join("/");
  if (!FILE_NAME.test(name)) throw new AppError("bad_request", "Use a name with letters, numbers and dashes, for example ui.");
  if (!FOLDERS[place].under.some((u) => u.join("/") === under)) throw new AppError("bad_request", "Rules can't be kept in this folder. Pick another place.");
  return { ...ref, root, parts: [...FOLDERS[place].at, ...bits] };
}

const titleOf = (path: string) => titleOfName(basename(path, ".md"));

function whyBroken(err: unknown): string {
  if (err instanceof FrontMatterError || err instanceof UnreadableFile || err instanceof AppError) return err.message;
  console.error("rule file could not be read", err);
  return "It could not be read.";
}

const bad = (message: string) => new AppError("bad_request", message);

export function checkFields(given: unknown): RuleFields {
  const f = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;
  if (!WHENS.includes(f.when as RuleWhen) || typeof f.text !== "string" || !Array.isArray(f.files) || f.files.some((x) => typeof x !== "string") || !(f.about === null || typeof f.about === "string")) throw bad("The page sent something the server could not read. Reload the page and try again.");
  const when = f.when as RuleWhen;
  const files = [...new Set((f.files as string[]).map((x) => x.trim()).filter(Boolean))];
  if (when === "files" && files.length === 0) throw bad("Write which files, for example migrations/** or *.sql.");
  if (files.length > 50 || files.some((x) => x.length > 200 || /[\n"]/.test(x))) throw bad("Keep the list of files short: up to 50, each on its own.");
  const about = (f.about as string | null)?.replace(/\s+/g, " ").trim() || null;
  if (about !== null && about.length > 200) throw bad("Say in under 200 letters what it is about.");
  if (f.text.trim() === "") throw bad("Write at least one rule, or remove the file.");
  if (f.text.trimStart().startsWith("---")) throw bad("Start with words, not with a line of dashes.");
  return { when, files: when === "files" ? files : [], about: when === "needed" ? about : null, text: f.text };
}
