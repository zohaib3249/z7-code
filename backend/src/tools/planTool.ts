import { planGaps, readPlan } from "../../../shared/plan.ts";
import { OwnToolError, type OwnTool } from "./ownServer.ts";
export { PLAN } from "./ways.ts";

const PROBLEMS = {
  title: "The plan has no title. Give it one short line that says what is there when it is done.",
  steps: "The plan has no steps, so the user would see nothing. Write at least one step with a title.",
  step: "One of the steps has no title. Give every step a short title.",
  long: "This is too much for one plan: at most 40 steps, 80 entries in a part, one line for a title and 4,000 letters for a text. If the change is really that big, plan the first part of it that is useful by itself.",
  file: "Files are named from the top folder of this repo, like src/reports/csv.ts. Don't name files outside of it: for a change in another repo give that step its repo.",
};

const text = (description: string) => ({ type: "string", description });
const list = (description: string, required: string[], properties: Record<string, object>) => ({ type: "array", description, items: { type: "object", required, properties } });
const flow = (description: string) => list(description, ["text"], { text: text("One thing that happens, with the name of the function"), at: text("File and line, like src/report.ts:42. For what is new, only the file") });

/**
 * What it is called with becomes a version of the plan beside the chat, see `workspace/plans.ts`. Always in view, although it
 * is long: a tool that a chat began without stays out of view in Claude Code, also after the user picks Detail.
 */
export const PLAN_TOOL: OwnTool = {
  name: "plan",
  about: "Show the user the plan beside the chat, once it is complete, and the whole of it again when something changes. If something is missing it is not shown, and you are told what. Nothing is done until the user starts it.",
  always: true,
  takes: {},
  shape: {
    type: "object",
    required: ["title", "summary", "where", "decided", "repos", "before", "after", "steps", "tests", "command"],
    properties: {
      title: text("What is there when it is done, in a few words"),
      summary: text("Context: what is wanted and why, for somebody who has not read the code"),
      where: text("Context: where this lives now, or that nothing like it exists yet"),
      decided: { type: "array", items: { type: "string" }, description: "Context: what the user decided, and what you decided for them and why. One sentence each" },
      repos: list("Context: the other repos that use what changes", ["repo", "uses", "state", "why"], { repo: text("Its name"), uses: text("What it uses, with file and line"), state: { type: "string", enum: ["works", "changes", "unchecked"], description: "works = goes on as it is. changes = must change too. unchecked = you could not look" }, why: text("Why that is so") }),
      before: flow("Logic before: how it works today, from what sets it off to what comes out. Empty only when nothing like it exists"),
      after: flow("Logic after: the same flow in the same order, so the step that differs stands out"),
      steps: {
        type: "array",
        description: "Code changes, in the order they can be done and checked. Running the tests and the review come by themselves and are no steps. Changes in another repo are steps of their own, with repo",
        items: {
          type: "object",
          required: ["title", "who", "context", "files", "done"],
          properties: {
            title: text("What this step does, in a few words"),
            repo: text("Only for a change in another repo: its name. Its files are named from its own top folder"),
            who: text("The agent that does it, like coder or tester"),
            follows: text("The skill or rule it follows, by name. Leave it out when there is none"),
            context: text("What its builder has to know, who sees only this step: the place in the repo to do it like, with file and line; names and shapes from earlier steps, word for word; what must stay as it is; the trap you saw. A line or two for a small step"),
            details: text("Only what belongs to no single file: a command to run, an order to keep, something a person has to do. Nothing about folders, branches or git: the app does that"),
            files: list("The files it touches, tests too", ["path", "how", "changes"], {
              path: text("From the top folder of the repo"),
              how: { type: "string", enum: ["new", "changed", "deleted"] },
              changes: list("One entry for each function or part. New: what it holds. Deleted: what takes its place", ["part", "what"], { part: text("The function, class, key or place, like rowsToCsv"), what: text("From what to what"), code: text("Only where the exact words matter") }),
            }),
            done: text("A command and what comes out, or what is seen on the page. Not: it works"),
          },
        },
      },
      tests: list("Test cases with real values", ["title", "kind", "setup", "action", "expect", "file"], {
        title: text("The case, in a few words"),
        kind: { type: "string", enum: ["new", "edge", "stays"], description: "new = behaviour that is new. edge = an unusual case. stays = works today and must still work" },
        setup: text("What is set up, with real values"),
        action: text("What is done"),
        expect: text("What must come out, exactly"),
        file: text("The test file it goes in. Empty when somebody looks at it by hand"),
      }),
      command: text("What runs these tests, one command per line, from the top of the repo; for another repo with its name in front, like shop-api: npm test. Empty when all is looked at by hand"),
      risks: { type: "array", items: { type: "string" }, description: "What could go wrong or be felt elsewhere, and what is done about it" },
      open: { type: "array", items: { type: "string" }, description: "What is not known yet, and who can say it" },
    },
  },
  run: async (given) => {
    const read = readPlan(given);
    if ("problem" in read) throw new OwnToolError(PROBLEMS[read.problem]);
    const gaps = planGaps(read.plan);
    if (gaps.length > 0) throw new OwnToolError(`The user does not see this plan yet, because something is missing. Look it up in the code, then call this again with the whole plan:\n${gaps.map((g) => `- ${g}`).join("\n")}`);
    return "The user sees the plan beside the chat now, with buttons to start or change it. Say in one or two sentences what it changes, don't repeat it, and stop. Change nothing yet.";
  },
};
