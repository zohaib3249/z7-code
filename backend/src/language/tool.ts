import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { Problem } from "../../../shared/language.ts";
import { git } from "../git/git.ts";
import { realPath } from "../lib/realPath.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import type { Checked } from "./check.ts";
import { fenceProblem } from "./fenced.ts";
import type { Languages } from "./languages.ts";

export const PROBLEMS = `mcp__${USER_SERVER}__problems`;
export const PROBLEMS_LINE = `${PROBLEMS}: the errors and broken code rules in the files you changed, from the project's own TypeScript, ESLint, Ruff and Python types (Oxlint and Ruff of the app where the project has no rules), as the user sees them in the editor. Call it when you finished changing code and before you say you are done, put right what your change brought, and call it again until that is gone. The rules are the project's: change one, loosen it or turn it off (eslint.config, .oxlintrc.json, ruff or pyproject.toml, tsconfig, or a comment in the code) only when the user asked for it or said yes.`;

const MOST_SHOWN = 60;
const MOST_ELSEWHERE = 15;

export interface ProblemsFor {
  languages: Pick<Languages, "whole">;
  /** The folders this chat works in; its own first. */
  folders(): readonly string[];
}

export function problemsTool({ languages, folders }: ProblemsFor): OwnTool {
  return {
    name: "problems",
    about: `Checks code with the project's own tools (TypeScript, ESLint, Ruff, Python types) and says what is wrong, file by file. It only looks: nothing is changed. Without anything it checks the files changed on this branch and what they broke elsewhere.`,
    takes: {},
    mayTake: {
      what: `"changed" (the usual) = the files changed on this branch; "all" = the whole project, which can take minutes`,
      paths: "In place of that: some files or folders, one on each line, from the top folder of the repo",
      folder: "The full path of the folder, when it is not the chat's own: another worktree or repo you work in for this chat",
    },
    async run({ what = "changed", paths = "", folder = "" }, _callId, signal) {
      const known = folders();
      if (known.length === 0) throw new OwnToolError("This chat has no repo, so there is nothing to check.");
      const root = folder === "" ? known[0]! : known.find((f) => realPath(f) === realPath(folder));
      if (root === undefined) throw new OwnToolError(`Only the folders of this chat are checked: ${known.join(", ")}.`);
      if (!existsSync(root)) throw new OwnToolError("The chat's folder is not there yet.");
      if (what !== "changed" && what !== "all") throw new OwnToolError(`"what" is "changed" or "all".`);
      const stopped = fenceProblem();
      if (stopped !== null) throw new OwnToolError(stopped);
      const real = realPath(root);
      const files = paths.trim() !== "" ? await filesUnder(real, paths) : what === "all" ? null : await changedIn(real);
      if (files?.length === 0) return paths.trim() !== "" ? "There are no such files." : "No file is changed on this branch, so there is nothing to check.";
      return answer(await languages.whole(real, files, signal ?? new AbortController().signal), files);
    },
  };
}

async function filesUnder(root: string, paths: string): Promise<string[]> {
  const asked = paths.split("\n").map((p) => p.trim()).filter(Boolean).map((p) => (isAbsolute(p) ? relative(root, realPath(p)) : p.replace(/^\.\//, "").replace(/\/+$/, "")));
  if (asked.some((p) => p.startsWith(".."))) throw new OwnToolError("Give paths inside of the repo.");
  const r = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", "--", ...asked.map((p) => (p === "" ? "." : p))]);
  return r.stdout.split("\0").filter((f) => f !== "" && existsSync(join(root, f)));
}

/** Not committed yet, and what the branch has that the main one has not. */
export async function changedIn(root: string): Promise<string[]> {
  const list = async (args: string[]) => (await git(root, args)).stdout.split("\0").filter(Boolean);
  const base = (await git(root, ["merge-base", "HEAD", "refs/remotes/origin/HEAD"])).stdout.trim();
  const all = await Promise.all([list(["diff", "--name-only", "-z", "--relative", base === "" ? "HEAD" : base, "--"]), list(["ls-files", "-z", "--others", "--exclude-standard"])]);
  return [...new Set(all.flat())].filter((f) => existsSync(join(root, f)));
}

const line = (p: Problem) => `  ${p.at[0]}:${p.at[1]} ${p.level} ${p.text.split("\n").slice(0, 4).join("\n    ")} (${[p.from, p.rule].filter(Boolean).join(" ")}${p.fixable ? ", can be fixed by itself" : ""})`;

export function answer({ problems, more, checkers }: Checked, files: readonly string[] | null): string {
  const mine = new Set(files ?? []);
  const own = files === null ? problems : problems.filter((p) => mine.has(p.path));
  const elsewhere = files === null ? [] : problems.filter((p) => !mine.has(p.path) && p.level === "error");
  const listed = (list: readonly Problem[], most: number) => {
    const out: string[] = [];
    let path = "";
    for (const p of list.slice(0, most)) {
      if (p.path !== path) out.push((path = p.path));
      out.push(line(p));
    }
    if (list.length > most) out.push(`… and ${list.length - most} more. Put these right first, or give \`paths\`.`);
    return out.join("\n");
  };
  const worst = [...own].sort((a, b) => Number(a.level !== "error") - Number(b.level !== "error"));
  const shown = own.length > MOST_SHOWN ? worst.slice(0, MOST_SHOWN).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.at[0] - b.at[0])) : own;
  const done = checkers.filter((c) => c.state === "ok");
  const failed = checkers.filter((c) => c.state === "failed");
  const said: string[] = [];
  if (checkers.length === 0) said.push("Nothing here is checked: no checker here knows these files. Run the project's own check if it has one.");
  else if (own.length === 0 && done.length > 0) said.push(`No problems ${files === null ? "in the project" : `in ${files.length === 1 ? "this file" : `these ${files.length} files`}`}. Checked with ${[...new Set(done.map((c) => c.name))].join(", ")}.`);
  if (own.length > 0) said.push(`${own.length + (files === null ? more : 0)} ${own.length === 1 ? "problem" : "problems"}:\n${listed(shown, MOST_SHOWN)}${own.length > MOST_SHOWN ? `\n… and ${own.length - MOST_SHOWN} more. Put these right first, or give \`paths\`.` : ""}`);
  if (elsewhere.length > 0) said.push(`Errors in files that are not changed here. Your change may have caused them; those that were there before stay as they are:\n${listed(elsewhere, MOST_ELSEWHERE)}`);
  if (failed.length > 0) said.push(`Not checked:\n${failed.map((c) => `  ${c.name}${c.folder === "" ? "" : ` in ${c.folder}`}: ${c.why ?? ""}`).join("\n")}`);
  const by = new Set(own.filter((p) => p.fixable).map((p) => p.from));
  const ways = [by.has("ESLint") ? "npx eslint --fix <files>" : "", by.has("Ruff") ? "ruff check --fix <files>" : ""].filter(Boolean);
  if (ways.length > 0) said.push(`Those that can be fixed by itself: ${ways.join(" and ")}, only for the files you changed.`);
  if (own.length > 0) said.push("Put right what your change brought. Don't switch a rule off to be rid of it, unless the user wants that.");
  return said.join("\n\n");
}
