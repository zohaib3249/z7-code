import { resolve } from "node:path";
import type { ToolCall, ToolPicture } from "../types.ts";

/** One thing a program wants to do, in the words our checks know: Claude Code's names for tools. */
export type Step = Pick<ToolCall, "tool" | "input" | "cwd"> & { /** A tool of the app: it was checked, or will be, when it gets here (`OtherSession.own`). */ own?: true };
/** Why it can't be known what the program wants. It is refused then. */
export class Unclear extends Error {}

/** A tool call as the Agent Client Protocol has it. Every part may be missing. */
export interface AcpCall {
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  name?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: { path?: string }[] | null;
  content?: AcpContent[] | null;
}
interface AcpContent {
  type?: string;
  path?: string;
  oldText?: string | null;
  newText?: string;
  content?: { type?: string; text?: string; data?: string };
}

type Sort = "command" | "edit" | "read" | "grep" | "glob" | "fetch" | "search" | "list";
const SORTS: Record<string, Sort> = {
  ...Object.fromEntries(["shell", "bash", "run_shell_command", "run_command"].map((n) => [n, "command"])),
  ...Object.fromEntries(["write", "edit", "patch", "apply_patch", "multiedit", "replace", "write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content"].map((n) => [n, "edit"])),
  ...Object.fromEntries(["read", "list", "list_directory", "read_file", "view_file", "list_dir"].map((n) => [n, "read"])),
  ...Object.fromEntries(["grep", "grep_search"].map((n) => [n, "grep"])),
  glob: "glob",
  find_by_name: "glob",
  ...Object.fromEntries(["webfetch", "web_fetch", "read_url_content"].map((n) => [n, "fetch"])),
  ...Object.fromEntries(["websearch", "google_web_search", "search_web"].map((n) => [n, "search"])),
  ...Object.fromEntries(["todowrite", "todoread", "update_topic", "update_steps"].map((n) => [n, "list"])),
};
/** What the protocol says about a tool whose name nobody knows. */
const KINDS: Record<string, Sort | "delete"> = { execute: "command", edit: "edit", delete: "delete", read: "read", search: "grep", fetch: "fetch" };

const str = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const shell = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Antigravity's names for the same, next to those of the others. */
const COMMANDS = ["command", "CommandLine", "command_line", "commandLine"];
const PATHS = ["path", "file_path", "filePath", "absolute_path", "dir_path", "TargetFile", "target_file", "AbsolutePath", "DirectoryPath", "SearchPath", "SearchDirectory", "Path", "File"];

/**
 * What a call does. `cwd` = the chat's folder. `name` = the tool, when it is known. `titled` = the title is the whole
 * command, as far as it was seen; of another program it could be cut short, and then it is no command.
 */
export function stepsOf(call: AcpCall, { cwd, name, titled }: { cwd: string; name: string | null; titled: boolean }): Step[] {
  const raw = (typeof call.rawInput === "object" && call.rawInput !== null ? call.rawInput : {}) as Record<string, unknown>;
  const known = name === null ? undefined : SORTS[name.toLowerCase()];
  const sort = known ?? (name === null || titled ? undefined : KINDS[call.kind ?? ""]) ?? (name === null ? KINDS[call.kind ?? ""] : undefined);
  if (sort === undefined) return [{ tool: name ?? call.title ?? "an unknown tool", input: raw, cwd }];
  const title = str(call.title) ?? "";
  const content = call.content ?? [];
  const paths = () => {
    const given = [...content.filter((c) => c.type === "diff").map((c) => c.path), ...(call.locations ?? []).map((l) => l.path), ...PATHS.map((k) => raw[k])].flatMap((p) => str(p) ?? []);
    return [...new Set(given.map((p) => resolve(cwd, p)))];
  };
  switch (sort) {
    case "command": {
      const lines = new Set(COMMANDS.flatMap((k) => str(raw[k]) ?? []));
      // Which one it runs, nobody could tell.
      if (lines.size > 1) throw new Unclear("It named more than one command.");
      const command = str(Array.isArray(raw.command) ? raw.command.map((w) => (/^[\w@%+=:,./-]+$/.test(String(w)) ? String(w) : shell(String(w)))).join(" ") : [...lines][0]) ?? str(raw.cmd) ?? (titled ? str(title) : undefined);
      if (command === undefined) throw new Unclear("It didn't say which command.");
      const text = content.map((c) => c.content?.text ?? "").join("\n");
      const said = titled ? /^\[current working directory (.+?)\](?: \((.+)\))?$/m.exec(text) : null;
      const where = str(raw.cwd) ?? str(raw.Cwd) ?? str(raw.workdir) ?? said?.[1];
      const about = str(raw.description) ?? said?.[2];
      return [{ tool: "Bash", input: { command, ...(about === undefined ? {} : { description: about }) }, cwd: where === undefined ? cwd : resolve(cwd, where) }];
    }
    case "edit": {
      const files = paths();
      if (files.length === 0) throw new Unclear("It didn't say which file.");
      return files.map((file) => {
        const diffs = content.filter((c) => c.type === "diff" && c.path !== undefined && resolve(cwd, c.path) === file);
        const [diff] = diffs;
        if (diff && (diff.oldText ?? "") === "") return { tool: "Write", input: { file_path: file, content: diff.newText ?? "" }, cwd };
        return { tool: "Edit", input: { file_path: file, old_string: diffs.map((d) => d.oldText ?? "").join("\n"), new_string: diffs.map((d) => d.newText ?? "").join("\n") }, cwd };
      });
    }
    case "delete": {
      const files = paths();
      if (files.length === 0) throw new Unclear("It didn't say which file.");
      return [{ tool: "Bash", input: { command: `rm ${files.map(shell).join(" ")}` }, cwd }];
    }
    case "read": {
      const files = paths();
      // A folder it lists.
      if (files.length === 0 && titled && title !== "") files.push(resolve(cwd, title));
      if (files.length === 0) throw new Unclear("It didn't say which file.");
      return files.map((file) => ({ tool: "Read", input: { file_path: file }, cwd }));
    }
    case "grep":
    case "glob": {
      const [path] = paths();
      return [{ tool: sort === "grep" ? "Grep" : "Glob", input: { pattern: str(raw.pattern) ?? str(raw.Pattern) ?? str(raw.query) ?? str(raw.Query) ?? title, path: path ?? cwd }, cwd }];
    }
    case "fetch": {
      const urls = [...new Set([str(raw.url), str(raw.Url), ...(`${title}\n${str(raw.prompt) ?? ""}`.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? [])].flatMap((u) => u ?? []))];
      if (urls.length === 0) throw new Unclear("It didn't say which page.");
      return urls.map((url) => ({ tool: "WebFetch", input: { url, prompt: "" }, cwd }));
    }
    case "search":
      return [{ tool: "WebSearch", input: { query: str(raw.query) ?? title }, cwd }];
    case "list":
      // One that only looks at its list, or names what it is at, changes no list.
      if (Array.isArray(raw.steps)) return [{ tool: "TodoWrite", input: { todos: (raw.steps as { title?: unknown; status?: unknown }[]).map((s) => ({ content: String(s?.title ?? ""), activeForm: String(s?.title ?? ""), status: s?.status === "done" || s?.status === "completed" ? "completed" : s?.status === "in_progress" ? "in_progress" : "pending" })) }, cwd }];
      return [Array.isArray(raw.todos) ? { tool: "TodoWrite", input: { todos: raw.todos }, cwd } : { tool: "TaskList", input: {}, cwd }];
  }
}

/** What came back, as text. */
export function outputOf(call: AcpCall): string {
  const said = (call.content ?? []).flatMap((c) => (c.type !== "content" ? [] : typeof c.content?.text === "string" ? [c.content.text] : c.content?.type === "image" ? ["[image]"] : [])).join("\n");
  if (said !== "") return said;
  const raw = call.rawOutput as { output?: unknown; error?: unknown } | string | null | undefined;
  if (typeof raw === "string") return raw;
  return str(raw?.output) ?? str(raw?.error) ?? "";
}

export const picturesOf = (call: AcpCall): ToolPicture[] => (call.content ?? []).flatMap((c) => (c.type === "content" && c.content?.type === "image" && c.content.data ? [{ data: c.content.data }] : []));
