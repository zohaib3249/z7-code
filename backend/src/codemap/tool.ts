import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { apiList, apiText, block, byName, fullName, lineOf, outline, overview, placeOf, reach, search, userLines } from "./answers.ts";
import type { CodeMap } from "./codeMap.ts";
import { groupsOf } from "./groups.ts";
import type { Sym } from "./store.ts";
import { plainCode } from "./sole.ts";
import type { View } from "./view.ts";

export const CODE_MAP = `mcp__${USER_SERVER}__code_map`;

/** For every agent and helper that reads code. */
export const CODE_MAP_LINE = `${CODE_MAP}: the map of this repo's code, always as the files are now: functions, classes, components, all APIs and pages, and which page asks for which API. Ask it first when you want to know what there is, where something is, who uses it, which code answers under an address, or what a change reaches; then open only the lines it names. Search the text for what is no name in the code: messages, settings, other kinds of files.`;
/** With the start of a chat; `about` is made in answers.ts. */
export const codeMapText = (about: string): string =>
  about === "" ? "" : `# The code here\n${about}\nThis was so when the chat began. For more, and as it is now: ${CODE_MAP}.\n- Before you write a new function, component or class, look with do "find" whether there is one already.\n- Before you change what others use, look with do "reach" what depends on it, and change those places too.`;

const MOST_FOUND = 15;
const MOST_CODE = 160;
const MOST_IN_GROUP = 120;
const MOST_LINES = 40;

/** Where a chat may look. The first is the one meant when nothing is said. */
export interface MapPlace {
  title: string;
  folder: string;
}

export interface MapFor {
  map: CodeMap;
  /** The repo of the chat; null = it has none. */
  here(): MapPlace | null;
  /** All others it may look into, by name. */
  others(): readonly MapPlace[];
  /** Not closed by a guardrail. */
  mayRead(path: string): boolean;
}

export function codeMapTool({ map, here, others, mayRead }: MapFor): OwnTool {
  const placeFor = (repo: string): MapPlace => {
    const own = here();
    if (repo === "" && own) return own;
    const all = [...(own ? [own] : []), ...others()];
    if (all.length === 0) throw new OwnToolError("There is no repo here to look into.");
    const names = () => [...new Set(all.map((p) => p.title))].join(", ");
    if (repo === "") throw new OwnToolError(`Say which repo with \`repo\`. There are: ${names()}.`);
    const found = all.find((p) => p.title.toLowerCase() === repo.toLowerCase() || p.folder === repo.replace(/\/$/, ""));
    if (!found) throw new OwnToolError(`${JSON.stringify(repo)} is no repo here. There are: ${names()}.`);
    return found;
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
  const withDoc = (s: Sym, text: string) => (s.doc === "" || text.includes(s.doc.split("\n")[0]!) ? text : `${s.doc}\n\n${text}`);
  const one = (view: View, asked: string): { s: Sym; others: Sym[] } => {
    if (asked === "") throw new OwnToolError("Give `name`: a function, class or component, for example Orders.save or src/orders.py:save.");
    const [s, ...others] = byName(view, asked);
    if (s) return { s, others };
    const near = search(view, asked, 5);
    throw new OwnToolError(`Nothing is called ${JSON.stringify(asked)} in this code.${near.length === 0 ? "" : ` Maybe you mean:\n${near.map((n) => `- ${lineOf(view, n)}`).join("\n")}`}`);
  };
  const alsoCalled = (view: View, others: readonly Sym[]) => (others.length === 0 ? "" : `${block("Others with this name; ask for one as file:name", others.slice(0, 8).map((o) => `${placeOf(o)} ${o.kind} ${fullName(view, o)}`))}${others.length > 8 ? `\n- ${others.length - 8} more` : ""}`);
  return {
    name: "code_map",
    about: 'The map of this repo\'s code, always as the files are now. do "overview": what there is, or with `path` what stands in one folder or file. do "apis": every API and page by its address, who answers and who asks for it; `words` for some of them. do "find": functions, classes and components about something, the best first. do "show": one by its name: what it is, what it uses and who uses it. do "code": its code. do "uses": every place that uses it. do "reach": all that depends on it over several steps, and the tests for it.',
    always: true,
    takes: { do: '"overview", "apis", "find", "show", "code", "uses" or "reach"' },
    mayTake: {
      words: "find: what it is about or parts of its name, for example: send invoice mail. apis: a part of the address, a whole address, or who answers, for example: POST /orders",
      kind: 'apis: "apis" or "pages". Left out: both',
      group: "find: all of one kind from the overview, for example: database models",
      name: "show, code, uses, reach: its name (save), with its class (Orders.save), with its file (src/orders.py:save), or a line (src/orders.py:120)",
      path: "overview: a folder or a file, from the top of the repo",
      repo: "Another repo, by name or folder. Left out: the one of this chat",
    },
    run: async (given) => {
      const g = (key: string) => (typeof given[key] === "string" ? given[key].trim() : "");
      const { folder } = placeFor(g("repo"));
      try {
        const { view, named } = await map.view(folder);
        const path = g("path").startsWith(`${folder}/`) ? g("path").slice(folder.length + 1) : g("path");
        const name = g("name").replace(`${folder}/`, "");
        switch (g("do")) {
          case "overview":
            return overview(view, folder, named, path === folder || path === "." ? "" : path);
          case "apis":
            return apiList(view, g("words") || name || path, /^(apis|pages)$/.test(g("kind")) ? g("kind") : "");
          case "code": {
            const { s, others } = one(view, name);
            return [`${placeOf(s)}-${s.end} ${fullName(view, s)}`, withDoc(s, code(folder, s)), alsoCalled(view, others)].filter(Boolean).join("\n\n");
          }
          case "find": {
            if (g("group") !== "") {
              const groups = groupsOf(view);
              const hit = groups.find((x) => x.name.toLowerCase() === g("group").toLowerCase());
              if (!hit) throw new OwnToolError(`There is no such group here. There are: ${groups.map((x) => x.name.toLowerCase()).join(", ") || "none"}.`);
              return `${hit.all.slice(0, MOST_IN_GROUP).map((s) => `- ${fullName(view, s)} (${placeOf(s)})`).join("\n")}${hit.all.length > MOST_IN_GROUP ? `\n${hit.all.length - MOST_IN_GROUP} more` : ""}`;
            }
            const words = g("words") || name;
            if (words === "") throw new OwnToolError("Give `words`: what you look for, in a few words.");
            const found = search(view, words, MOST_FOUND);
            return found.length === 0 ? "Nothing in this code is called or described like that. Try another word for it, or search the text of the files." : found.map((s) => `- ${lineOf(view, s)}`).join("\n");
          }
          case "show": {
            if (/^([A-Za-z]+ )?\//.test(name)) return apiList(view, name, "");
            if (view.files.has(name || path)) return outline(view, name || path);
            const { s, others } = one(view, name);
            const inside = (view.byFile.get(s.path) ?? []).filter((c) => c.parent === s.id && c.kind !== "route");
            const users = view.usersOf(s);
            return [
              `${placeOf(s)}-${s.end} ${s.kind} ${fullName(view, s)}${s.note ? `\n${s.note}` : ""}`,
              /^(class|widget|interface|enum|component|constant)$/.test(s.kind) && inside.length > 0 ? `${s.sign}${s.doc ? `\n${s.doc}` : ""}\n\n${block("In it", inside.slice(0, 60).map((c) => `${c.line} ${c.sign}`))}` : `${s.sign}${s.doc ? `\n${s.doc}` : ""}`,
              block("It answers", view.apisOf(s).slice(0, 12).map(apiText)),
              block("It uses from this repo", view.usedBy(s).slice(0, 25).map((u) => `${fullName(view, u)} (${placeOf(u)})`)),
              users.length === 0 ? "Nothing in this code uses it by name." : block("Used here", userLines(view, users, 12)),
              alsoCalled(view, others),
            ].filter(Boolean).join("\n\n");
          }
          case "uses": {
            const { s, others } = one(view, name);
            const users = view.usersOf(s);
            return [users.length === 0 ? `Nothing in this code uses ${fullName(view, s)} (${placeOf(s)}) by name. It may be started from outside, by a framework, or by a name put together while it runs.` : block(`${fullName(view, s)} (${placeOf(s)}) is used here`, userLines(view, users, MOST_LINES * 2)), alsoCalled(view, others)].filter(Boolean).join("\n\n");
          }
          case "reach": {
            const { s, others } = one(view, name);
            const { steps, files, tests, more } = await reach(view, s, 4);
            const maybe = view.usersOf(s).filter((u) => !u.sure);
            return [
              steps.length === 0 && files.size === 0 ? `Nothing in this code depends on ${fullName(view, s)} (${placeOf(s)}) for certain.` : `${fullName(view, s)} (${placeOf(s)}) reaches ${files.size} other files${more ? " at least" : ""}.`,
              ...steps.map((all, i) => `${block(i === 0 ? "Use it directly" : `${i + 1} steps away`, all.slice(0, MOST_LINES).map((u) => `${placeOf(u)} ${u.kind} ${fullName(view, u)}`))}${all.length > MOST_LINES ? `\n- ${all.length - MOST_LINES} more` : ""}`),
              block("Maybe too, called on something of an unknown kind", userLines(view, maybe, 10)),
              tests.size === 0 ? "No test reaches it for certain." : block("Tests that reach it", [...tests].sort().slice(0, 20)),
              alsoCalled(view, others),
            ].filter(Boolean).join("\n\n");
          }
          default:
            throw new OwnToolError('`do` is one of: "overview", "apis", "find", "show", "code", "uses", "reach".');
        }
      } catch (err) {
        if (err instanceof AppError) throw new OwnToolError(err.message);
        throw err;
      }
    },
  };
}
