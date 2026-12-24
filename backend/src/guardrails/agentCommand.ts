import type { SessionAgent, SessionHelper } from "../providers/types.ts";
import { fileChange } from "../runs/readOnly.ts";
import { addressIn, FETCHERS, hostOf, isHere } from "./rules.ts";
import { onlyLooks } from "./looks.ts";
import type { CommandLine } from "./shell.ts";

// "Run commands" doesn't give an agent by the back door what the user did not allow it: changing files, the web, Jira.
// `block` = the line shows that it does; `ask` = the app can't tell. The reasons of `block` are read by Claude and shown
// under the step, those of `ask` stand on the user's card.

/** Well-known ways to run tests or check types, with nothing in the line that writes. */
const TESTS = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|typecheck)(?::[\w-]+)?|(?:(?:npx|pnpm exec|uv run|poetry run|python3? -m) )?(?:pytest|unittest|vitest run|jest|tsc --noEmit|mypy|ruff check)|node (?:--[\w=-]+ )*--test|go (?:test|vet)|cargo (?:test|check))(?:\s|$)/;
const WRITES = /\s(?:-u|-w|-o|--\S*(?:fix|update|write|output|report|watch|xml)\S*)(?:[\s=]|$)/;
/** A runner counts as "hidden" because of the code it starts; anything else that hides a command shows in the text. */
const onlyTests = (text: string, line: CommandLine) => !/[`$<]|\beval\b/.test(text) && line.commands.every((c) => onlyLooks(c) || (TESTS.test(c.words.join(" ")) && !WRITES.test(c.words.join(" ")) && c.writes.every((w) => w.startsWith("/dev/"))));

/** Null = not to be seen, like `https://$HOST`. */
const hostAt = (url: string) => (/^[a-z]*:?\/{0,2}[^/]*\$/i.test(url) ? null : hostOf(url));

type Answer = { decision: "block" | "ask"; reason: string };
const DECIDES = "The user decides that on the Agents page. Don't look for another way to do the same thing. Go on without it, or say what you would need it for.";
const JIRA = /(^|\.)atlassian\.net$|^api\.atlassian\.com$/;
const JIRA_PROGRAMS = new Set(["jira", "acli"]);
const CLAUDE = /^(claude|codex)$|^@anthropic-ai\/claude-code|^@openai\/codex/;

export function agentCommand(who: Pick<SessionAgent | SessionHelper, "title" | "uses"> & { tests?: boolean }, { text, line, cwd, helper, jiraHost }: { text: string; line: CommandLine; cwd: string; helper: boolean; jiraHost: string | null }): Answer | null {
  const block = (reason: string): Answer => ({ decision: "block", reason: `Blocked: ${who.title} ${reason}` });
  const unsure: string[] = [];
  const may = new Set(who.uses);
  if (helper && line.commands.some((c) => c.words.slice(0, 4).some((w) => CLAUDE.test(w)) && !/^(ls|cat|grep|rg|which|type|command|echo|cd|find|head|tail|git)$/.test(c.words[0]!) && !/^(--version|-v|--help)$/.test(c.words[1] ?? ""))) return block("is a helper, and a helper can't start another one, also not with a command. Do it yourself, or say in your answer what is missing.");

  if (!may.has("change")) {
    const files = fileChange(text, cwd);
    if (files.does === "changes") return block(`may not change files, and \`${files.what}\` does. ${DECIDES}`);
    if (files.does === "unsure" && !(who.tests && onlyTests(text, line))) unsure.push("change files");
  }
  if (!may.has("web") || !may.has("jira")) {
    const isJira = (host: string) => JIRA.test(host) || host === jiraHost;
    const fetches = line.commands.filter((c) => FETCHERS.has(c.words[0]!) && !/^(--version|--help|-V)$/.test(c.words[1] ?? ""));
    const hosts = fetches.flatMap((c) => c.words.slice(1).flatMap(addressIn)).map(hostAt).filter((h) => h === null || !isHere(h));
    if (!may.has("jira") && (hosts.some((h) => h !== null && isJira(h)) || line.commands.some((c) => JIRA_PROGRAMS.has(c.words[0]!)))) return block(`may not look in Jira, also not with a command. ${DECIDES}`);
    if (!may.has("web")) {
      const host = hosts.find((h) => h !== null);
      if (host) return block(`may not use the web, and this goes to ${host}. ${DECIDES}`);
      const hidden = fetches.some((c) => !c.words.slice(1).some((w) => isHere(hostAt(addressIn(w)[0] ?? w) ?? "")));
      const inside = line.hidden && [...text.matchAll(/https?:\/\/[^\s"'`)]+/g)].some(([url]) => !isHere(hostOf(url) ?? ""));
      if (hidden || inside) unsure.push("use the web");
    }
  }
  return unsure.length === 0 ? null : { decision: "ask", reason: `${who.title} may not ${unsure.join(" or ")}, and the app can't tell whether this command does that.` };
}
