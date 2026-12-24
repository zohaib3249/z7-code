// The made-up Claude on Auto: "auto demo", "auto demo with failing tests", "auto demo with a question", in any mix.
// Files, tests and commits are real, in the chat's folder.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { csvPlan } from "./fakePlans.ts";

export class Stopped extends Error {}
const TESTS = "node --test test/csv.test.mjs";
const GOOD = 'const cell = (v) => (/[",\\n]/.test(String(v)) ? `"${String(v).replaceAll(\'"\', \'""\')}"` : String(v));\nexport const toCsv = (rows) => rows.map((r) => r.map(cell).join(",")).join("\\n");\n';
const BAD = 'export const toCsv = (rows) => rows.map((r) => r.join(",")).join("\\n");\n';

export async function autoWork(text, { say, use, used, asked, own, sleep, stopped }) {
  const pace = Number(process.env.FAKE_CLAUDE_THINKS ?? 2500);
  const id = () => `toolu_${randomUUID().slice(0, 12)}`;
  const wait = async (part = 1) => {
    for (let i = 0; i < 10; i++) {
      if (stopped()) throw new Stopped();
      await sleep((pace * part) / 10);
    }
    if (stopped()) throw new Stopped();
  };
  const tool = async (name, input) => {
    const at = id();
    use(at, `mcp__user__${name}`, input);
    const r = await own("user", name, input);
    used(at, r.text, r.failed);
    if (stopped()) throw new Stopped();
    return r.text;
  };
  const helper = (name, description, prompt) => {
    const at = id();
    use(at, "Agent", { subagent_type: name, description, prompt });
    const step = (tool, input, output = "ok", failed = false) => {
      const call = id();
      use(call, tool, input, at);
      used(call, output, failed, at);
    };
    return { at, step, done: (said) => used(at, said) };
  };
  const write = (h, path, content) => {
    mkdirSync(path.split("/").slice(0, -1).join("/") || ".", { recursive: true });
    writeFileSync(path, content);
    h.step("Write", { file_path: `${process.cwd()}/${path}`, content }, "written");
  };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Sam", "-c", "user.email=sam@example.com", ...args], { encoding: "utf8" });
  const commit = (message) => {
    git("add", "-A");
    const r = git("commit", "-q", "-m", message);
    const at = id();
    use(at, "Bash", { command: `git commit -m "${message}"` });
    used(at, r.stdout + r.stderr, r.status !== 0);
  };
  const report = (step, outcome, line, short, more = {}) => tool("report", { step, outcome, line, short, ...more });

  const plan = async () => {
    const p = helper("planner", "Find out what the export needs", "Find the files for a CSV download on the reports page. Say what changes in which file.");
    await wait();
    p.step("Grep", { pattern: "ReportPage" }, "src/ReportPage.tsx");
    p.step("Read", { file_path: `${process.cwd()}/README.md` }, existsSync("README.md") ? readFileSync("README.md", "utf8").slice(0, 500) : "");
    await wait();
    p.done("Two parts that share no file: `src/csv.mjs` with its test, and the button in `src/ExportButton.tsx`.");
    return report("plan", "done", "Split the work in two parts that share no file, so both can be done at the same time.", "2 parts, no shared file");
  };
  const code = async (broken) => {
    const [a, b] = [helper("coder", "Turn rows into CSV", "Write `src/csv.mjs` with `toCsv(rows)`, and its test. Rules: no new package."), helper("coder", "Add the export button", "Add `src/ExportButton.tsx`. Use the button the repo has. Disabled while the report loads.")];
    await wait();
    write(a, "src/csv.mjs", broken ? BAD : GOOD);
    write(b, "src/ExportButton.tsx", 'export function ExportButton({ rows, loading }: Props) {\n  return <Button disabled={loading} onClick={() => download(rows)}>Download CSV</Button>;\n}\n');
    await wait();
    write(a, "test/csv.test.mjs", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { toCsv } from "../src/csv.mjs";\n\ntest("rows", () => assert.equal(toCsv([["a", 1]]), "a,1"));\ntest("commas stay in one cell", () => assert.equal(toCsv([["a,b", 1]]), \'"a,b",1\'));\n');
    a.done("`toCsv` is there, with 2 tests.");
    await wait();
    b.done("The button is there. It is disabled while the report loads.");
    return report("code", "done", "Rows can be turned into a CSV file, and the reports page has a button for it.", "3 files changed");
  };
  const tests = async () => {
    for (let n = 1; n < 4; n++) {
      const t = helper("tester", n === 1 ? "Run the tests" : "Run the tests again", `Run \`${TESTS}\` and say what fails.`);
      await wait();
      const r = spawnSync("sh", ["-c", TESTS], { encoding: "utf8" });
      t.step("Bash", { command: TESTS }, (r.stdout + r.stderr).slice(-3000), r.status !== 0);
      t.done(r.status === 0 ? "Both tests pass." : "1 of 2 failed: a comma inside a cell breaks the row.");
      if (r.status === 0) return report("test", "passed", n === 1 ? "Ran 2 tests. Both pass." : "Ran the 2 tests again. Both pass now.", "2 of 2 passed", { command: TESTS });
      await report("test", "failed", "Ran 2 tests. 1 failed: commas inside a cell break the file.", "1 of 2 failed", { command: TESTS });
      const c = helper("coder", "Keep commas inside a cell", "A comma inside a cell has to stay in it. Fix `src/csv.mjs`, not the test.");
      await wait();
      write(c, "src/csv.mjs", GOOD);
      c.done("Cells with a comma are in quotes now.");
    }
    return "";
  };
  const review = async () => {
    const r = helper("reviewer", "Read the whole change", "Read every changed file whole. Say what is really wrong.");
    await wait();
    r.step("Read", { file_path: `${process.cwd()}/src/csv.mjs` }, GOOD);
    await wait();
    r.done("Nothing is wrong. I could not try it in a browser.");
    return report("review", "clean", "Read the whole change. Nothing is wrong.", "Nothing to fix");
  };
  const pull = async () => {
    commit("Download a report as CSV");
    return report("pull", "done", "The pull request is ready to open.", "Ready", { title: "Download reports as CSV", text: "**What is different:** the reports page has a button that saves the rows as a CSV file.\n\n**Tested:** 2 new tests, commas inside a cell among them.\n\n**Look at:** `src/csv.mjs`." });
  };
  const steps = { Plan: plan, Code: () => code(/failing/.test(text)), "Test and fix": tests, Review: review, "Pull request": pull };
  /** Until the app says that something else comes first. */
  const from = async (first) => {
    const names = Object.keys(steps);
    for (const name of names.slice(names.indexOf(first))) {
      const said = await steps[name]();
      if (/End your answer|the user wrote something/i.test(said)) break;
    }
  };

  if (/A check failed/.test(text)) {
    const c = helper("coder", "Fix the failed check", "The check on GitHub fails. Find out why and fix the cause.");
    await wait();
    write(c, "src/csv.mjs", `// One line for each row.\n${readFileSync("src/csv.mjs", "utf8")}`);
    c.done("Fixed.");
    commit("Fix the check");
    return say(["The check failed because a comment was missing. It is there now."]);
  }
  const at = /It is at the step “(.+?)”/.exec(text)?.[1];
  if (at) await from(steps[at] ? at : "Pull request");
  else if (/Start coding from the plan/.test(text)) {
    await tool("way", { way: "code", why: "You started the plan", repos: ["web-app"] });
    await from("Code");
  } else {
    await say(["The planner looks at the reports page first, then two coders do it at the same time."]);
    if (/plan first/.test(text)) {
      await tool("way", { way: "plan", why: "You want to read the plan first", repos: ["web-app"] });
      await tool("plan", { ...csvPlan(false), title: "Auto demo: download reports as CSV" });
      await report("plan", "done", "The plan is ready to read.", "3 steps");
      return say(["The plan is ready. Nothing has changed yet."]);
    }
    await tool("way", { way: "code", why: "It is clear what has to change, so I start", repos: ["web-app"] });
    if (/question/.test(text)) {
      await plan();
      const given = await asked(id(), "AskUserQuestion", { questions: [{ question: "Which rows should the file have?", header: "Rows", multiSelect: false, options: [{ label: "Only the ones on the page", description: "Quick, and what people see" }, { label: "All rows of the month", description: "Can take a few seconds" }] }] });
      if (!given) throw new Stopped();
      await from("Code");
    } else await from("Plan");
  }
  return say(["The reports page has a button now that saves the rows as a CSV file. Two tests check it, commas inside a cell among them."]);
}
export const isAuto = (text) => /\bauto demo\b/i.test(text) || (existsSync("src/csv.mjs") && /A check failed/.test(text)) || /It is at the step “/.test(text);
