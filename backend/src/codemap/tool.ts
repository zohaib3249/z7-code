import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { realPath } from "../lib/realPath.ts";
import { AppError } from "../lib/errors.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { apiText, block, byFile, byName, fullName, outline, overview, placeOf, reach, userLines } from "./answers.ts";
import { apiDetail, apiList, askedFrom, pageList, wasteText } from "./apiAnswers.ts";
import type { CodeMap } from "./codeMap.ts";
import { type Spot, type World, worldOf } from "./flow.ts";
import { groupsOf } from "./groups.ts";
import { repoRoot, topOf } from "./links.ts";
import { search } from "./search.ts";
import type { Sym } from "./store.ts";
import { plainCode } from "./sole.ts";
import { treeText } from "./tree.ts";
import type { View } from "./view.ts";

export const CODE_MAP = `mcp__${USER_SERVER}__code_map`;

/** For every agent and helper that reads code. */
export const CODE_MAP_LINE = `${CODE_MAP}: the map of the code, always as the files are now: functions, classes, components, all APIs with what they take and give, pages with the APIs they ask for, and all files of a folder. Look for code with it first, and again each time you need the next thing, not only at the start: what there is and where ("find", "overview"), how something is written ("code"), who uses it ("uses"), what a change reaches ("reach"), which code answers under an address ("apis"). One call takes the place of several searches and whole files. Then open only the lines it names. Ask in your own words: it knows other words for the same thing. Search the text only for what has no name in the code (messages, settings, other kinds of files), or when the map doesn't have it.
  Every folder has its own map: other repos and other worktrees too. Without \`repo\` it looks in the chat's own folder, so when you work or read in another one, give that folder's full path as \`repo\` in every call. A map that is not ready yet is made while your call waits.`;
/** For all who read, whichever program they are. */
export const CODE_MAP_TEXT = `# Finding code\n${CODE_MAP_LINE}\nIf you see only its name, get it with ToolSearch ("select:${CODE_MAP}") once.`;
/** For an agent of another repo. */
export const codeMapElsewhere = (folder: string): string => `${CODE_MAP_TEXT}\nYour repo is not the one of the chat: give \`repo\` "${folder}" in every call.`;
/** With the start of a chat; `about` is made in answers.ts. */
export const codeMapText = (about: string): string =>
  about === "" ? "" : `# The code here\n${about}\nThis was so when the chat began. For more, and as it is now: ${CODE_MAP}.\n- Before you write a new function, component or class, look with do "find" whether there is one already.\n- Before you change what others use, look with do "reach" what depends on it, and change those places too.`;

const MOST_FOUND = 15;
const MOST_CODE = 160;
const MOST_IN_GROUP = 120;
const MOST_LINES = 40;

const isEmptyFolder = (path: string): boolean => {
  try {
    return readdirSync(path).every((n) => n === ".git");
  } catch {
    return false;
  }
};

/** Where a chat may look. The first is the one meant when nothing is said. */
export interface MapPlace {
  title: string;
  folder: string;
  branch?: string | null;
}

export interface MapFor {
  map: CodeMap;
  /** The repo of the chat; null = it has none. */
  here(): MapPlace | null;
  /** The other folders the chat works in. */
  beside?(): readonly MapPlace[];
  /** All others it may look into, by name. */
  others(): readonly MapPlace[];
  /** Those that belong to this one: the repo of the pages and the repo of the APIs they ask for. */
  linked(folder: string): readonly MapPlace[];
  /** Not closed by a guardrail. */
  mayRead(path: string): boolean;
}

export function codeMapTool({ map, here, beside = () => [], others, linked, mayRead }: MapFor): OwnTool {
  const places = (): MapPlace[] => {
    const own = here();
    return [...(own ? [own] : []), ...beside(), ...others()];
  };
  const placeFor = (repo: string): MapPlace => {
    const own = here();
    if (repo === "" && own) return own;
    const all = places();
    if (all.length === 0) throw new OwnToolError("There is no repo here to look into.");
    const names = () => [...new Set(all.map((p) => p.title))].join(", ");
    if (repo === "") throw new OwnToolError(`Say which repo with \`repo\`. There are: ${names()}.`);
    const found = all.find((p) => p.title.toLowerCase() === repo.toLowerCase() || p.folder === repo.replace(/\/$/, "")) ?? [...(own ? [own] : []), ...beside()].find((p) => p.branch === repo);
    if (!found) throw new OwnToolError(`${JSON.stringify(repo)} is no repo here, and no folder with code in ${own ? own.title : "one"}. There are: ${names()}.${own ? ` Leave \`repo\` out for ${own.title}.` : ""}`);
    return found;
  };
  /** One repo can hold several projects, and an agent calls their folders repos too: "api" in shop, "shop/api", or the whole path. */
  const placeOrFolder = async (repo: string): Promise<{ place: MapPlace; inside: string }> => {
    const all = places();
    let asked = repo.replace(/^\.\//, "").replace(/\/+$/, "");
    if (asked.startsWith("/")) {
      // By its path: any folder with git it may read, also a worktree nobody told the app about.
      const top = topOf(realPath(asked));
      const known = top === null ? undefined : all.find((p) => realPath(p.folder) === top);
      if (known) asked = `${known.folder}${realPath(asked).slice(top!.length)}`;
      else if (top !== null && (repoRoot(top) !== top || !all.some((p) => top.startsWith(`${realPath(p.folder)}/`))) && mayRead(join(top, "README.md"))) {
        const title = all.find((p) => realPath(p.folder) === realPath(repoRoot(top)))?.title ?? top.split("/").at(-1)!;
        return { place: { title, folder: top }, inside: realPath(asked).slice(top.length + 1) };
      }
    }
    if (asked === "" || all.some((p) => p.title.toLowerCase() === asked.toLowerCase() || p.folder === asked || (p.branch != null && p.branch === asked))) return { place: placeFor(asked), inside: "" };
    for (const place of all) {
      const start = [`${place.folder}/`, `${place.title}/`].find((s) => asked.toLowerCase().startsWith(s.toLowerCase()));
      // By its bare name only in the repo of the chat.
      if (start === undefined && place.folder !== here()?.folder) continue;
      const wanted = `/${(start === undefined ? asked : asked.slice(start.length)).toLowerCase()}/`;
      let best = "";
      for (const file of (await map.view(place.folder)).view.files) {
        const at = `/${file.toLowerCase()}`.indexOf(wanted);
        if (at < 0 || (start !== undefined && at > 0)) continue;
        const folder = file.slice(0, at + wanted.length - 2);
        if (best === "" || folder.split("/").length < best.split("/").length) best = folder;
      }
      if (best !== "") return { place, inside: best };
      const bare = start === undefined ? asked : asked.slice(start.length);
      if (!bare.split("/").includes("..") && isEmptyFolder(join(place.folder, bare))) throw new OwnToolError(`${bare} in ${place.title} is empty here: it is a repo of its own whose code was not fetched into this folder. Tell the user. \`git submodule update --init\` in ${place.folder} gets it.`);
    }
    return { place: placeFor(asked), inside: "" };
  };
  const worldFor = async (place: MapPlace, view: View, named: string): Promise<World> => {
    // A folder of this same repo is in its map already: pages and APIs in one repo find each other by themselves.
    const other = named === "" ? null : (await placeOrFolder(named)).place;
    const all = other === null || other.folder === place.folder ? linked(place.folder) : [other];
    const spots: Spot[] = [];
    for (const p of new Map(all.filter((o) => o.folder !== place.folder).map((o) => [o.folder, o])).values()) {
      // One that is still being looked through is left out, unless it was asked for.
      const got = await map.view(p.folder).catch((err: unknown) => {
        if (named !== "" || !(err instanceof AppError)) throw err;
        return null;
      });
      if (got) spots.push({ ...p, view: got.view });
    }
    return worldOf({ ...place, view }, spots);
  };
  const code = (folder: string, s: Sym): string => {
    if (!mayRead(join(folder, s.path))) return "Its code is closed to you by a guardrail.";
    let all: string[];
    try {
      all = plainCode(s.path, readFileSync(join(folder, s.path), "utf8")).split("\n");
    } catch {
      return "";
    }
    const lines = all.slice(s.line - 1, Math.min(s.end, s.line - 1 + MOST_CODE));
    return `${lines.map((l, i) => `${s.line + i}\t${l}`).join("\n")}${s.end - s.line + 1 > MOST_CODE ? `\n… to line ${s.end}` : ""}`;
  };
  /** What is said above it; what is said inside of it is in the code already. */
  const withDoc = (s: Sym, text: string) => (s.doc === "" || text.includes(s.doc.split("\n")[0]!) ? text : `${s.doc}\n${text}`);
  const one = (view: View, asked: string, isIn: (s: Sym) => boolean): { s: Sym; others: Sym[] } => {
    if (asked === "") throw new OwnToolError("Give `name`: a function, class or component, for example Orders.save or src/orders.py:save.");
    const all = byName(view, asked);
    const [s, ...others] = [...all.filter(isIn), ...all.filter((x) => !isIn(x))];
    if (s) return { s, others };
    const near = search(view, asked, 5).map((f) => f.s);
    throw new OwnToolError(`Nothing is called ${JSON.stringify(asked)} in this code.${near.length === 0 ? "" : ` Closest:\n${byFile(view, near)}`}`);
  };
  const alsoCalled = (view: View, others: readonly Sym[]) => (others.length === 0 ? "" : `${block("Others with this name; ask for one as file:name", others.slice(0, 8).map((o) => `${placeOf(o)} ${o.kind} ${fullName(view, o)}`))}${others.length > 8 ? `\n+${others.length - 8} more` : ""}`);
  return {
    name: "code_map",
    about: 'The map of this repo\'s code, always as the files are now. do "overview": what there is, or with `path` what stands in one folder or file. do "tree": all files of the repo or of the folder `path`, also those that are no code. do "find": functions, classes and components about something, in your own words, the best first; it also knows other words for it and always gives the closest. do "apis": every API by its address and who asks for it; `words` for some of them, and for a few also what each takes and gives, and which fields nobody reads. do "pages": the pages the user sees and the APIs each asks for. do "unused": APIs nobody asks for and fields nobody reads. do "show": one by its name: what it is, what it uses and who uses it. do "code": its code. do "uses": every place that uses it. do "reach": all that depends on it over several steps, and the tests for it.',
    always: true,
    takes: { do: '"overview", "tree", "find", "apis", "pages", "unused", "show", "code", "uses" or "reach"' },
    mayTake: {
      words: "find: what it is about or parts of its name, for example: send invoice mail. apis, pages, unused: a part of the address, a whole address, who answers, or what it is about, for example: POST /orders",
      group: "find: all of one kind from the overview, for example: database models",
      name: "show, code, uses, reach: its name (save), with its class (Orders.save), with its file (src/orders.py:save), or a line (src/orders.py:120)",
      path: "overview, tree: a folder or a file, from the top of the repo",
      repo: "Another repo by its name, another worktree by its full path, or a folder in this repo that is a project of its own. Left out: the folder of this chat",
      with: "apis, pages, unused: the repo that belongs to this one, when pages and APIs are in two. Left out: those the user connected and those of this chat. Not needed for two folders of one repo",
    },
    run: async (given) => {
      /** With several folders in one chat an answer says which it is about, or one is taken for the other. */
      const from: { place: MapPlace | null } = { place: null };
      const said = await answer(given, from);
      const p = from.place;
      return p === null || (beside().length === 0 && p.folder === here()?.folder) ? said : `In ${p.folder}${p.branch ? `, branch ${p.branch}` : ""}:\n${said}`;
    },
  };
  async function answer(given: Record<string, unknown>, from: { place: MapPlace | null }): Promise<string> {
    const g = (key: string) => (typeof given[key] === "string" ? given[key].trim() : "");
    try {
      // A full path says itself where it is.
      const full = [g("path"), g("name").replace(/:[^/]*$/, "")].find((p) => g("repo") === "" && p.startsWith("/") && topOf(realPath(p)) !== null);
      const { place, inside } = await placeOrFolder(full ?? g("repo"));
      const within = full === undefined ? inside : "";
      from.place = place;
      const { folder } = place;
      const { view, named } = await map.view(folder);
      const isIn = (s: Sym) => within === "" || s.path.startsWith(`${within}/`);
      const short = (text: string) => (text.startsWith("/") && full !== undefined ? realPath(text) : text).replace(`${realPath(folder)}/`, "").replace(`${folder}/`, "");
      const isTop = ["", ".", folder, realPath(folder)].includes(g("path"));
      const given = isTop ? "" : short(g("path")).replace(/^\.\//, "");
      const path = within === "" || `${given}/`.startsWith(`${within}/`) ? given : given === "" ? within : `${within}/${given}`;
      /** Addresses are linked over the whole repo. */
      const whole = (text: string) => (within === "" ? text : `This is for all of ${place.title}; ${within} is a folder in it.\n${text}`);
      const about = g("words") || short(g("name")) || given;
      const name = short(g("name"));
      switch (g("do")) {
        case "overview":
          return overview(view, folder, named, path);
        case "tree":
          return treeText(folder, path);
        case "apis":
          return whole(apiList(await worldFor(place, view, g("with")), about, g("kind") === "pages" ? "pages" : "apis"));
        case "pages":
          return whole(pageList(await worldFor(place, view, g("with")), about));
        case "unused":
          return whole(wasteText(await worldFor(place, view, g("with")), about));
        case "code": {
          const { s, others } = one(view, name, isIn);
          return [`${placeOf(s)}-${s.end} ${fullName(view, s)}`, withDoc(s, code(folder, s)), alsoCalled(view, others)].filter(Boolean).join("\n");
        }
        case "find": {
          if (g("group") !== "") {
            const groups = groupsOf(view);
            const hit = groups.find((x) => x.name.toLowerCase() === g("group").toLowerCase());
            if (!hit) throw new OwnToolError(`There is no such group here. There are: ${groups.map((x) => x.name.toLowerCase()).join(", ") || "none"}.`);
            const all = hit.all.filter(isIn);
            if (all.length === 0) return `None of them is in ${within}. Leave \`repo\` out to see those of all of ${place.title}.`;
            return `${all.slice(0, MOST_IN_GROUP).map((s) => `${fullName(view, s)} (${placeOf(s)})`).join("\n")}${all.length > MOST_IN_GROUP ? `\n+${all.length - MOST_IN_GROUP} more` : ""}`;
          }
          const words = g("words") || name;
          if (words === "") throw new OwnToolError("Give `words`: what you look for, in a few words.");
          const found = search(view, words, within === "" ? MOST_FOUND : MOST_FOUND * 20).filter((f) => isIn(f.s)).slice(0, MOST_FOUND);
          if (found.length === 0) return "There is nothing in this code the map could find by words. Search the text of the files.";
          return `${found.some((f) => f.said) ? "" : "Nothing here is called or described like that. Closest in meaning:\n"}${byFile(view, found.map((f) => f.s))}`;
        }
        case "show": {
          if (/^([A-Za-z]+ )?\//.test(name)) return apiList(await worldFor(place, view, g("with")), name, "");
          const file = [name, `${within}/${name}`, name === "" ? path : ""].find((p) => p !== "" && view.files.has(p));
          if (file !== undefined) return outline(view, file);
          const { s, others } = one(view, name, isIn);
          const inside = (view.byFile.get(s.path) ?? []).filter((c) => c.parent === s.id && c.kind !== "route");
          const users = view.usersOf(s);
          const world = await worldFor(place, view, g("with"));
          const far = askedFrom(world, s);
          const answers = view.apisOf(s);
          return [
            `${placeOf(s)}-${s.end} ${s.kind} ${fullName(view, s)}${s.note ? `\n${s.note}` : ""}`,
            /^(class|widget|interface|enum|component|constant)$/.test(s.kind) && inside.length > 0 ? `${s.sign}${s.doc ? `\n${s.doc}` : ""}\n${block("In it", inside.slice(0, 60).map((c) => `${c.line} ${c.sign}`))}` : `${s.sign}${s.doc ? `\n${s.doc}` : ""}`,
            block("It answers", answers.length <= 2 ? answers.map((api) => apiDetail(world, { spot: world.here, api, data: view.data.forApi(api) })) : answers.slice(0, 12).map(apiText)),
            block("It uses from this repo", view.usedBy(s).slice(0, 25).map((u) => `${fullName(view, u)} (${placeOf(u)})`)),
            users.length + far.length === 0 ? "Nothing in this code uses it by name." : block("Used here", [...userLines(view, users, 12), ...far.slice(0, 12)]),
            alsoCalled(view, others),
          ].filter(Boolean).join("\n");
        }
        case "uses": {
          const { s, others } = one(view, name, isIn);
          const users = view.usersOf(s);
          const far = askedFrom(await worldFor(place, view, g("with")), s);
          return [users.length + far.length === 0 ? `Nothing in this code uses ${fullName(view, s)} (${placeOf(s)}) by name. It may be started from outside, by a framework, or by a name put together while it runs.` : block(`${fullName(view, s)} (${placeOf(s)}) is used here`, [...userLines(view, users, MOST_LINES * 2), ...far.slice(0, MOST_LINES)]), alsoCalled(view, others)].filter(Boolean).join("\n");
        }
        case "reach": {
          const { s, others } = one(view, name, isIn);
          const own = await reach(view, s, 4);
          // A framework calls "validate" or "save" by itself: then it reaches whoever uses its class.
          const holder = own.steps.length === 0 && own.files.size === 0 ? (view.byFile.get(s.path) ?? []).find((c) => c.id === s.parent && c.kind.startsWith("class")) : undefined;
          const { steps, files, tests, more } = holder ? await reach(view, holder, 4) : own;
          const maybe = view.usersOf(s).filter((u) => !u.sure);
          const many = `${files.size} other file${files.size === 1 ? "" : "s"}${more ? " at least" : ""}`;
          const itself = `${fullName(view, s)} (${placeOf(s)})`;
          return [
            steps.length === 0 && files.size === 0 ? `Nothing in this code depends on ${itself} for certain.` : holder ? `Nothing calls ${itself} by name; a framework or the class above it may. Its class ${fullName(view, holder)} reaches ${many}, and what follows is about that class.` : `${itself} reaches ${many}.`,
            ...steps.map((all, i) => `${block(i === 0 ? "Use it directly" : `${i + 1} steps away`, all.slice(0, MOST_LINES).map((u) => `${placeOf(u)} ${u.kind} ${fullName(view, u)}`))}${all.length > MOST_LINES ? `\n+${all.length - MOST_LINES} more` : ""}`),
            block("Maybe too, called on something of an unknown kind", userLines(view, maybe, 10)),
            tests.size === 0 ? "No test reaches it for certain." : block("Tests that reach it", [...tests].sort().slice(0, 20)),
            alsoCalled(view, others),
          ].filter(Boolean).join("\n");
        }
        default:
          throw new OwnToolError('`do` is one of: "overview", "tree", "find", "apis", "pages", "unused", "show", "code", "uses", "reach".');
      }
    } catch (err) {
      if (err instanceof AppError) throw new OwnToolError(err.message);
      throw err;
    }
  }
}
