import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { RepoName } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { type OwnTool, ownServer, OwnToolError } from "../tools/ownServer.ts";
import type { RepoNotes } from "./notes.ts";

/** With a capital: a tool server of the user can never have this name. */
export const NOTES_SERVER = "Notes";
export const NOTE = `mcp__${NOTES_SERVER}__add`;

/** Said to an agent that commits in a repo the team has pages about. The rest is in the tool. */
export const NOTES_LINE = `${NOTE}: after a commit, what the next agent would get wrong without knowing it. It takes the place of the files in the inbox folder.`;
/** With an agent's first commit, as long as the chat has no note: the line at the start is forgotten by then. */
export const COMMITS = /\bgit\b[^|;&]*\scommit\b/;
export const NOTE_AT_COMMIT = `No note from this chat yet. If this commit adds, removes, renames or changes what goes through a stream, table, bucket, API, schedule, deploy or variable, or a page is wrong now, keep that with ${NOTE} (ToolSearch "select:${NOTE}") before you end. Else ignore this.`;
const HOW = `Writes down one thing the next agent would get wrong without knowing it. It is kept with this branch and goes into the team's pages after the merge. Most commits need no note.
- Worth a note: a stream, table, topic, bucket, API, schedule, deploy or variable that was added, removed or renamed, or what it carries changed; a trap that cost you time, and the way around; a rule the user gave you; something in the pages that is wrong or out of date.
- Not worth one: what the diff says, ordinary fixes, test results, plans, guesses.
- One fact per note, with the file, like: Reads tweets-{env} now, not posts-{env} (src/consumer.py:41).
Never write a password or key. This replaces the files in the inbox folder of the team's pages: don't write those. After the merge the notes are checked and put into the pages.`;

export interface NoteTaker {
  notes: RepoNotes;
  /** The repo and branch a chat works on. Null = there is none on GitHub. */
  placeOf(threadId: string): Promise<{ repo: RepoName; branch: string } | null>;
}

export function notesServer(taker: NoteTaker, threadId: string): McpSdkServerConfigWithInstance {
  return ownServer(NOTES_SERVER, noteTools(taker, threadId));
}

/** The same, as tools of the app for any program. */
export function noteTools({ notes, placeOf }: NoteTaker, threadId: string): OwnTool[] {
  return [
    {
      name: "add",
      about: HOW,
      takes: { note: "One fact in one or two sentences, with the file and line" },
      run: async ({ note }) => {
        const at = await placeOf(threadId);
        if (!at) throw new OwnToolError("This work has no branch on GitHub, so there is nothing to keep the note with. Tell the user instead.");
        try {
          notes.add(randomUUID(), at.repo, at.branch, threadId, note!);
        } catch (err) {
          throw err instanceof AppError ? new OwnToolError(err.message) : err;
        }
        return "Kept.";
      },
    },
  ];
}
