import type { AutoLine, AutoStage, AutoStop } from "../../../shared/auto.ts";
import { STAGE_NAMES, STAGES } from "../../../shared/auto.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { DIRECT } from "../tools/direct.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";

export const REPORT = `mcp__${USER_SERVER}__report`;

export const WHO: Record<AutoStage, AutoLine["who"]> = { plan: "Planner", code: "Coder", test: "Tester", review: "Reviewer", pull: "Watcher", checks: "Watcher" };

const OUTCOMES = {
  plan: ["done"],
  code: ["done", "nothing"],
  test: ["passed", "failed", "none", "cannot"],
  review: ["clean", "fixed"],
  pull: ["done", "none"],
  checks: ["done"],
} as const satisfies Record<AutoStage, readonly string[]>;
type Outcome = (typeof OUTCOMES)[AutoStage][number];

/** What an agent says at the end of a step. */
export interface Report {
  step: AutoStage;
  outcome: Outcome;
  /** For the chat. */
  line: string;
  /** For the list of steps. */
  short: string;
  /** Tests: the command that was run. */
  command: string;
  /** Pull request. */
  title: string;
  text: string;
}

const one = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Throws what Claude has to do about it. */
export function readReport(given: Record<string, unknown>): Report {
  const step = STAGES.find((s) => s === given.step);
  if (!step) throw new OwnToolError(`"step" is one of ${STAGES.join(", ")}.`);
  const outcome = OUTCOMES[step].find((o) => o === given.outcome);
  if (!outcome) throw new OwnToolError(`The outcome of ${step} is one of ${OUTCOMES[step].join(", ")}.`);
  const line = one(given.line, 300);
  if (line === "") throw new OwnToolError('"line" is one short sentence for the user: what was done, or what came out.');
  const title = one(given.title, 200);
  const text = typeof given.text === "string" ? given.text.trim().slice(0, 20_000) : "";
  if (step === "pull" && outcome === "done" && (title === "" || text === "")) throw new OwnToolError('For the pull request give "title" and "text" too: the app opens it with them.');
  return { step, outcome, line, short: one(given.short, 40), command: typeof given.command === "string" ? given.command.trim() : "", title, text };
}

/** `take` keeps it and returns what comes next for Claude, or throws an OwnToolError. */
export const reportTool = (take: (report: Report) => Promise<string>): OwnTool => ({
  name: "report",
  about: "Report that a step of the work is over: plan, code, test, review or pull, in this order, once each. The app checks it, shows the user your line, and tells you what comes next. For pull, the app opens the pull request with your title and text, or leaves the work on this computer if the user wants that.",
  always: true,
  takes: {},
  shape: {
    type: "object",
    required: ["step", "outcome", "line", "short"],
    properties: {
      step: { type: "string", enum: [...STAGES] },
      outcome: { type: "string", enum: [...new Set(Object.values(OUTCOMES).flat())], description: `plan: done. code: done, or nothing when no change is needed. test: passed, failed, none (this repo has no tests) or cannot (they can't be run here; say why). review: clean or fixed. pull: done, or none when the user wants nothing pushed or no pull request: the app then sends nothing. checks: done.` },
      line: { type: "string", description: "One plain sentence for the user, who does not read code. For example: Ran 42 tests. 2 failed: commas inside a cell break the file" },
      short: { type: "string", description: "The same in two to five words, about this repo only; it stays there when the work is over. For example: 2 of 42 failed" },
      command: { type: "string", description: "Only for test: the test command exactly as it was run last" },
      title: { type: "string", description: "Only for pull: the title of the pull request" },
      text: { type: "string", description: "Only for pull: its text. What is different for users, how it was tested, what a reviewer should look at, and which other repos use what changed and what it means for them" },
    },
  },
  run: async (given) => take(readReport(given)),
});

/** Nothing is sent, because the user said so. */
export const END_HERE = `Nothing was sent, and the user sees where the work is. Tell them in two to four sentences what is different now, how it was tested, and the branch it is on. Then end your answer. If they want the pull request later, report step "pull" with a title and a text: the app asks them once and opens it.`;
export const END = "Tell the user in two to four sentences what is different now and how it was tested. If something changed that other repos use, add the lines about them. Then end your answer.";

/** How a round goes, told once the lead knows that something has to change. */
export const ROUND_TEXT = (stop: AutoStop, own: boolean, kept = false) => `# From here on it goes by itself, ${kept ? "up to the commit. Nothing is sent" : "up to the pull request"}
The app shows the user where the work is: ${STAGES.map((s) => STAGE_NAMES[s]).join(", ")}. You lead it. At the end of each step call ${REPORT}, in this order; the app checks it and says what comes next. Go on in the same answer. Only while agents work for you, end your turn with one short sentence: you are told when one is done.
- Leave out what this work doesn't need: a change of a few lines needs no planner and no reviewer. Always test; if that can't be done, report it.
- Run the tests as one plain command, without a pipe or another command behind it: only then does the app see whether they passed. Commit after the tests are reported.
- What has to change in another repo belongs to this work: add it with add_folder, then change, test and commit it there too.
- The user is not watching, so ask only what would change the result and only they can know. Decide everything else, and say it in the report.
- ${own ? "You work in the user's own folder, where other work of theirs may be: make no commit and no branch unless they ask. It ends after the review." : "Commit once the tests are reported."} Never push, never open or merge a pull request, and never answer anybody on GitHub or in Jira: ${kept ? `the user wants nothing sent, and the app holds to it. Report step "pull" with outcome "none"` : `the app opens the pull request at that step, one for each repo you changed, merging stays with the user. If the user wants no pull request or nothing pushed, report that step with outcome "none"`}.
- When the user themselves asks to push, merge, deploy or leave out steps, that goes before all of this: call ${DIRECT}, and after their yes do it.
- Report what really happened: a test that was not run has not passed.${stop === "plan" ? `\n- The user wants to read the plan before anything changes. Show it with the plan tool, report step "plan", and end your answer. Changes are refused until they start it.` : ""}`;

export const NEXT = {
  code: "Kept. Now the change itself. Name in the coder's task the rules and the skill that fit this kind of change.",
  test: `Kept. Now the tests: let the tester run what this can break, and write what is missing for it. Run the command by itself, without a pipe. Then report step "test" with exactly that command.`,
  review: `Kept, the app saw the tests pass. Now the review: the reviewer reads the whole change against the rules too. What is really wrong and every broken rule goes back to the same coder, then the reviewer looks there again; matters of taste stay. Report step "review". For a change of a few lines you may leave it out and go on to the pull request.`,
  reviewUntested: `Kept; the user is told that nothing was tested. Now the review, more careful than usual, against the rules too. Report step "review".`,
  pull: `Kept. Now commit everything that belongs to this work, in each repo where files changed, leave out files that don't belong in the repo, and report step "pull" with a title and a text; with outcome "none" instead if the user wants nothing sent.`,
  keep: `Kept. Now commit everything that belongs to this work, in each repo where files changed, and leave out files that don't belong in the repo. The user wants nothing sent, so report step "pull" with outcome "none".`,
  again: `Kept, but files changed after the tests. Run them once more and report step "test".`,
  fix: (tries: number, most: number) => `Kept. Find the cause and let the same coder fix it, not the test, unless the test itself is wrong. Then run the tests again and report step "test". This was try ${tries} of ${most}.`,
  giveUp: (most: number) => `Kept. The tests failed ${most} times now, so don't go on alone. Ask the user with mcp__user__ask: say in plain words what fails and what you tried, and give them two or three ways to go on. After the answer you have ${most} new tries.`,
  works: (names: readonly string[]) => `${names.join(" and ")} still ${names.length === 1 ? "works" : "work"}, so this step is not over. End your turn; you are told when ${names.length === 1 ? "it is" : "they are"} done. Report the step then.`,
  user: "The user wrote something meanwhile. End your answer now with one short sentence; their message comes next, and after it you go on with this work.",
} as const;

/** The user leads the chat, so no steps go on by themselves. */
export const TAKEN = "The user took this work over and leads it. Do exactly what they ask in their message, then end your answer. There are no steps to report. Run tests, start a review or open a pull request only when they ask for it, and don't offer or ask about it.";
export const TAKEN_NOTE = `<note>${TAKEN}</note>`;

export const goOnText = (stage: AutoStage) => `Go on with the work. It is at the step “${STAGE_NAMES[stage]}”. Before you repeat a command that changes something, check that it did not take effect already. When the step is over, report it with ${REPORT}. If you can't go on without the user, ask them with mcp__user__ask.`;
export const foundChanges = (kept: boolean) => `You changed files, so this goes on up to ${kept ? "the commit; nothing is sent, as the user wants it" : "the pull request"}. ${NEXT.test} If the user said that they want no tests, or there is nothing to test, don't run any and don't ask: report it once with outcome "cannot" or "none".`;

/** For a message of the user while the work goes on, paused or not. */
export const besideNote = (stage: AutoStage, paused: boolean) =>
  `<note>The user wrote this in the middle of the work, which is ${paused ? "paused at" : "at"} the step “${STAGE_NAMES[stage]}”. Answer them first. If they ask for something the steps hold back or would do later, like push, merge, deploy or no tests, call ${DIRECT} now and then do all of it; a local commit is no answer to that. If it changes the work, take it in${paused ? `, and go on only if they ask for that` : ` and go on. If it doesn't, answer and end; you are asked to go on right after`}.</note>`;
