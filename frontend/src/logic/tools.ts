import type { ToolPayload } from "../../../shared/protocol.ts";

export interface Part {
  label: string;
  text: string;
  tone?: "add" | "remove";
}

const text = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v, null, 2));
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Tools of a connected service are called `mcp__<service>__<tool>`. */
function toolName(tool: string): string {
  const [, service, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  const plugin = /^plugin-(.+)$/.exec(service ?? "")?.[1];
  return service && name ? `${name} (from ${plugin ? `the plugin ${plugin}` : service})` : tool;
}

/** One line for a finished or running tool. */
/** "press “Save”, fill in “Name”" */
function pageSteps(steps: unknown): string {
  const words = (Array.isArray(steps) ? (steps as { do?: unknown; on?: unknown; text?: unknown }[]) : []).map((s) => (s.do === "click" ? `press “${s.on}”` : s.do === "type" ? `fill in “${s.on}”` : s.do === "press" ? `the key ${s.text}` : s.do === "go" ? `go to ${s.text}` : `look for “${s.text}”`));
  return words.length > 4 ? `${words.slice(0, 3).join(", ")} and ${words.length - 3} more` : words.join(", ");
}

/** The name of a file in the folder Claude Code has for things it throws away. Null = a file that stays. */
export const temporary = (path: unknown): string | null => (typeof path === "string" ? (/\/claude-\d+\/[^/]+\/[^/]+\/scratchpad\/(.+)$/.exec(path)?.[1] ?? null) : null);

export function toolTitle(tool: string, input: Record<string, unknown>, folder: string | null = null): string {
  const about = (words: string, ...keys: string[]) => {
    const what = keys.map((k) => str(input[k])).find((v) => v !== null);
    // From the chat's folder on; the rest is the same for every file.
    return what ? `${words} ${folder === null ? what : what.replaceAll(`${folder}/`, "")}` : null;
  };
  const thrown = temporary(input.file_path);
  const line = (() => {
    if (thrown !== null && (tool === "Write" || tool === "Edit" || tool === "Read")) return `${tool === "Edit" ? "Change" : tool} the temporary file ${thrown}`;
    switch (tool) {
      case "Bash":
        return about("Command:", "command");
      case "Edit":
      case "NotebookEdit":
        return about("Change", "file_path", "notebook_path");
      case "Write":
        return about("Write", "file_path");
      case "Read":
        return about("Read", "file_path");
      case "Grep":
      case "Glob":
        return about("Search for", "pattern");
      case "WebFetch":
        return about("Open web page", "url");
      case "WebSearch":
        return about("Search the web for", "query");
      case "Task":
      case "Agent":
        return about("Helper:", "description");
      case "Skill":
        return str(input.skill) ? `Open skill ${str(input.skill)!.split(":").at(-1)}` : null;
      case "TaskCreate":
        return about("Add to the to-do list:", "subject");
      case "mcp__user__ask_main":
        return about("Ask the main agent:", "question");
      case "mcp__user__start_agents":
        return "Start other agents";
      case "ToolSearch":
        return String(input.query ?? "").startsWith("select:") ? `Get ready: ${String(input.query).slice(7).split(",").map((n) => n.trim().replace(/^mcp__.+?__/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase()).join(", ")}` : (about("Look for a tool:", "query") ?? "Get a tool ready");
      case "SendMessage":
        return about("Write to another agent:", "message");
      case "mcp__user__agents":
        return "Look how far its agents are";
      case "mcp__user__connections":
        return str(input.uses) ? `Look up which repos use ${str(input.uses)}` : str(input.repo) ? `Look up what ${str(input.repo)} shares with other repos` : "Look up how the repos hang together";
      case "mcp__user__chat_notes":
        return about("Look in other chats of this repo for", "find") ?? about("Look again at", "read") ?? "Look up what was decided, planned and added in this chat";
      case "mcp__user__memory":
        return input.do === "save" ? about("Remember:", "topic") : input.do === "change" ? (about("Change what is remembered about", "topic") ?? "Change what is remembered") : input.do === "forget" ? "Forget something that is no longer true" : (about("Look for", "words") ?? "Look at what is remembered");
      case "mcp__user__problems":
        return input.what === "all" ? "Check the whole project for problems" : str(input.paths) ? `Check for problems: ${str(input.paths)!.split("\n").join(", ")}` : "Check the changed files for problems";
      case "mcp__user__code_map":
        switch (input.do) {
          case "find":
            return about("Look for", "words", "group") ?? "Look for code";
          case "uses":
            return about("Who uses", "name");
          case "reach":
            return about("What a change reaches:", "name");
          case "show":
            return about("Look at", "name");
          case "code":
            return about("Read the code of", "name");
          case "apis":
            return about("Look for APIs:", "words", "path") ?? "Look over the APIs";
          case "pages":
            return about("Look for pages:", "words", "path") ?? "Look over the pages";
          case "unused":
            return "Look for code nobody uses";
          case "tree":
            return about("List the files of", "path") ?? "List the files";
          default:
            return about("Look over", "path") ?? "Look over the code of the repo";
        }
      case "mcp__user__get_repo":
        return about("Get the code of", "repo");
      case "mcp__user__add_folder":
        return about("Add a folder to this chat:", "folder");
      case "mcp__user__work_in":
        return about("Give work to an agent in", "repo");
      case "mcp__user__start_program":
        return about("Start a program:", "name") ?? about("Start a program:", "command");
      case "mcp__user__program":
        return input.stop === true ? "Stop a program" : "Look at what a program wrote";
      case "mcp__user__later":
        return about("Plan to look again:", "why") ?? (input.remove === undefined ? "Look up what is planned" : "Take out what was planned");
      case "mcp__user__look":
        return `Look at ${input.page === "/" ? "the page" : (str(input.page) ?? "the page")}${input.width === "phone" ? ", phone width" : ""}`;
      case "mcp__user__use_page":
        return `Use ${input.page === "/" ? "the page" : (str(input.page) ?? "the page")}: ${pageSteps(input.steps)}`;
      case "mcp__user__app_look":
        return about("Look up in this app:", "what") ?? "Look up what this app can do";
      case "mcp__user__app_do":
        return about("Prepare a card for you:", "why") ?? "Prepare a card for you";
      case "mcp__user__plan":
        return about("Write the plan:", "title") ?? "Write the plan";
      case "mcp__user__workflows":
        return Array.isArray(input.run) ? `Run the workflows ${input.run.join(", ")}` : input.stop !== undefined ? "Stop a workflow" : input.result !== undefined ? "Look how a workflow went" : "Look at the workflows of this repo";
      case "mcp__user__servers":
        return about("Work with the server or cluster", "place") ?? "Look up the servers and clusters";
      case "mcp__Artifacts__create":
        return about("Make the artifact", "title") ?? "Make an artifact";
      case "mcp__Artifacts__update":
        return about("Change an artifact:", "note") ?? "Change an artifact";
      case "mcp__Artifacts__read":
        return "Read an artifact";
      case "mcp__Artifacts__list":
        return "Look up the artifacts of this repo";
      case "mcp__Notes__add":
        return about("Note for the next agent:", "note") ?? "Write a note for the next agent";
      case "mcp__jira__ticket":
        return about("Read the ticket", "key");
      case "mcp__jira__my_tickets":
        return "Look up your open tickets";
      default:
        return null;
    }
  })();
  return visible(line ?? `Tool: ${toolName(tool)}`).replace(/\s+/g, " ");
}

const LABELS: Record<string, string> = {
  command: "Command",
  file_path: "File",
  notebook_path: "File",
  path: "Folder or file",
  old_string: "Text to take out",
  new_string: "Text to put in",
  new_source: "Text to put in",
  content: "New content of the whole file",
  url: "Address",
  query: "Search words",
  prompt: "Instructions",
  description: "Explanation",
};
/** The heart of the matter comes first; the rest keeps Claude's order. */
const FIRST = ["file_path", "notebook_path", "command", "url", "old_string", "new_string", "new_source", "content"];

/** All of a tool's input. Every field is kept: the user must see all they say yes to. */
export function inputParts(input: Record<string, unknown>): Part[] {
  const rank = (key: string) => (FIRST.indexOf(key) + 1 || FIRST.length + 1);
  return Object.entries(input)
    .filter(([key, value]) => !(key === "replace_all" && value === false))
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, value]) => {
      if (key === "replace_all") return { label: "Where", text: "Everywhere this text is found in the file" };
      if (key === "dangerouslyDisableSandbox" && value === true) return { label: "Protection", text: "Runs without the usual limits on what a command can reach" };
      const tone = key === "old_string" ? { tone: "remove" as const } : key === "new_string" ? { tone: "add" as const } : {};
      return { label: LABELS[key] ?? visible(key).replaceAll("_", " "), text: visible(text(value)) || "(empty)", ...tone };
    });
}

export function outputNote({ output, truncated }: ToolPayload): string | null {
  if (truncated) return "The output was very long. The end of it was not kept.";
  return output === "" ? "No output." : null;
}

/** An emoji is often made of a visible sign plus a joiner or a colour mark; those are left alone. */
const HIDDEN =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]|(?<!\p{Extended_Pictographic}\ufe0f?)[\u200d\ufe0f]/gu;

/**
 * Characters that show nothing or turn text around could make a command look like another one, so they are
 * spelled out. New lines and tabs stay.
 */
export function visible(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(HIDDEN, (c) => `[hidden character ${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
}
