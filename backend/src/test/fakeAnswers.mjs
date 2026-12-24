// What the stand-in for Claude Code answers to a question of the app outside of a chat, by the title of the wanted
// shape. For looking at the pages by hand.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** The changed files of a question, each with the lines it shows of the new version. */
function changed(asked) {
  const files = [];
  let at = 0;
  for (const l of asked.split("\n")) {
    const name = /^\+\+\+ b\/(\S+)/.exec(l)?.[1];
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (name) files.push({ path: name, lines: [] });
    else if (hunk) at = Number(hunk[1]);
    else if (files.length > 0 && /^[+ ]/.test(l)) files.at(-1).lines.push({ line: at++, added: l[0] === "+", text: l.slice(1) });
  }
  return files;
}

const ANSWERS = {
  pull: (asked) => {
    const subjects = (/<commits>\n([\s\S]*?)<\/commits>/.exec(asked)?.[1] ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    return { title: subjects[0] ?? "Change files", text: `This changes ${[...new Set(changed(asked).map((f) => f.path))].slice(0, 3).join(", ") || "files"}.\n\n${subjects.slice(0, 6).map((s) => `- ${s}`).join("\n")}` };
  },
  commit: (asked) => ({ message: `Change ${[...asked.matchAll(/^[a-z ]+: "([^"]+)"/gm)].map((m) => m[1].split("/").at(-1)).slice(0, 2).join(" and ") || "files"}` }),
  agent: (asked) => ({
    said: asked.includes("<change>") ? "I changed what you asked for and left the rest." : "The totals are made in src/total.ts and nothing tests them, so I made checking them its first rule.",
    title: "Report expert",
    description: "Anything that changes report numbers. Checks totals against known results before it finishes.",
    instructions: `Compare every total with a known result before you say it is done.\nRound only at the end, never in between.${asked.includes("<change>") ? "\nAsk before you change how totals are rounded." : ""}`,
    uses: ["read", "change", "commands"],
    helpers: ["tester", "nobody"],
    never: ["change prisma/**"],
    ask: [],
    context: [{ name: "how-totals-work.md", always: true, text: "# How totals work\n\n`src/total.ts` adds up all rows of a report." }],
  }),
  rule: (asked) => ({
    said: asked.includes("<change>") ? "Changed as you asked." : "You have one shared Button, but others were added next to it. A short rule for UI files fits best.",
    rules: [{ file: asked.includes("id: repo:rules/ui.md") && !asked.includes("for every repo, so don't") ? "repo:rules/ui.md" : "new:ui", when: "ui", lines: asked.includes("Shorter") ? "- Use Button from ui/button.tsx, never a new one." : "- Use Button from ui/button.tsx. Never write a new one.\n- If a style is missing, add it there as a variant." }],
  }),
  // Names the first added line of every other change.
  "rule-tried": (asked) => ({ broken: [...asked.matchAll(/Change (\d+):\n<change>\n([\s\S]*?)<\/change>/g)].filter((m, n) => n % 2 === 0).flatMap(([, n, text]) => { const line = text.split("\n").find((l) => /^\+[^+\s]/.test(l)); return line ? [{ change: Number(n), line: line.slice(1) }] : []; }) }),
  "rule-disagree": (asked) => {
    const files = [...asked.matchAll(/<file>\nid: (\S+)\n([\s\S]*?)<\/file>/g)].map(([, id, text]) => ({ id, line: text.split("\n").find((l) => l.startsWith("- ")) })).filter((f) => f.line);
    return { said: "", pairs: files.length < 2 ? [] : [{ firstFile: files[0].id, firstLine: files[0].line, secondFile: files.at(-1).id, secondLine: files.at(-1).line, why: "Both say how to do the same thing, in two ways." }] };
  },
  docs: () => ({
    said: "This repo serves the reports. I could not find out who calls the export.",
    summary: "Serves the reports of the shop.",
    pages: ["overview", "rules", "arch", "schema", "api", "resources", "connections", "commands", "totals"].map((name) => ({ name: `${name}.md`, holds: name === "totals" ? "how totals are added up" : "", when: name === "totals" ? "you touch totals" : "", text: `# ${name[0].toUpperCase()}${name.slice(1)}\n\nWhat the code says about ${name}. See [overview.md](overview.md).${name === "arch" ? "\n\nAsk joe@acme.com" : ""}` })),
    connections: [{ id: "postgres:shop.public.orders", direction: "in", what: "Orders", config: "DATABASE_URL", evidence: ["README.md:1"], status: "confirmed" }, { id: "kinesis:made-up", direction: "in", what: "x", config: "", evidence: ["nowhere.ts:3"], status: "confirmed" }],
    deploys: [],
    unknowns: ["Who calls the export"],
  }),
  Sql: (asked) => {
    const said = asked.split("<question>").at(-1);
    const tables = [...asked.matchAll(/^([\w.]+): (\w+) /gm)];
    const table = tables.find(([, name]) => said.includes(name.split(".").at(-1))) ?? tables[0];
    if (asked.includes("<error>")) return { answer: "The database did not know a name in it. Here is the statement with the right one.", sql: table ? `SELECT * FROM ${table[1]} LIMIT 20` : null };
    if (/explain|what does/i.test(said)) return { answer: "It reads rows and changes nothing.", sql: null };
    return table ? { answer: `This shows the 20 newest rows of ${table[1]}.`, sql: `SELECT *\nFROM ${table[1]}\nORDER BY ${table[2]} DESC\nLIMIT 20` } : { answer: "There are no tables here yet.", sql: null };
  },
  // Looks twice and then answers. "delete" tries what is refused, and offers the statement.
  SqlRead: (asked) => {
    const said = asked.split("<question>").at(-1);
    const { answer, sql } = ANSWERS.Sql(asked);
    const table = /FROM ([\w."]+)/.exec(sql ?? "")?.[1];
    const look = (run, why) => ({ run, why, answer: null, sql: null });
    if (!table) return { run: null, why: null, answer, sql };
    const looks = /<looked-up>\n([^]*?)\n<\/looked-up>/.exec(asked)?.[1].split("\n").map((l) => JSON.parse(l)) ?? [];
    if (/delete|remove/i.test(said)) return looks.length === 0 ? look(`DELETE FROM ${table} WHERE 1 = 0`, "To remove them") : { run: null, why: null, answer: "I may not change anything. Look at this statement and run it yourself.", sql: `DELETE FROM ${table} WHERE 1 = 0` };
    if (looks.length === 0) return look(`SELECT count(*) AS n FROM ${table}`, `How many rows ${table} has`);
    if (looks.length === 1) return look(`SELECT * FROM ${table} LIMIT 5`, "What they look like");
    return { run: null, why: null, answer: `There are ${looks[0].rows?.[0]?.[0] ?? "no"} rows in ${table}. The first ones are above.`, sql };
  },
  reply: () => ({ answer: "Yes, 5 tries a minute for each user. It is in limits.ts.", because: "limits.ts, line 41 counts tries by user id" }),
  // A question gets an answer, anything else changes the code.
  comments: (asked) => (asked.split("These are new:").at(-1).includes("?") ? { change: false, answer: "It counts per user, not per address.", because: "limits.ts, line 41", task: "" } : { change: true, answer: "", because: "", task: "Do what the comment asks for." }),
  answer: () => ({ answer: "Right, changed it.", because: "" }),
  review: (asked) => {
    const files = changed(asked);
    const lineOf = (path, text) => files.find((f) => f.path === path)?.lines.find((l) => l.text.includes(text))?.line ?? 0;
    if (files.some((f) => f.path === "src/rewards/limits.ts")) {
      const [award, limits, db] = ["src/rewards/award.ts", "src/rewards/limits.ts", "src/db/awards.ts"];
      return {
        what: "Until now a user could earn **any number of points in one day**. Now `award()` stops at 500 points for each user and day. What is over the limit is cut, not refused: someone with 480 points who earns 50 gets 20.\n\nThe day is saved with every award in a new column, so the sum for today is quick to find.",
        logic: [
          { title: "Find out which day it is", text: "`dayOf()` turns the time of the award into a day like `2026-12-22`. It uses UTC, so for a user in Hanoi the new day begins at 7 in the morning.", path: limits, line: lineOf(limits, "export function dayOf") },
          { title: "Add up what the user has today", text: "`pointsOn(userId, day)` sums the `awards` table for that user and day. Example: 300 + 180 = 480.", path: db, line: lineOf(db, "export async function pointsOn") },
          { title: "Cut what is over the limit", text: "`roomLeft(480)` is 20, so of 50 points only 20 are given. With no room left nothing is saved and `award()` answers with 0.", path: award, line: lineOf(award, "Math.min(points, roomLeft") },
          { title: "Save the award with its day", text: "The new row gets the `day`, so the next sum counts it.", path: award, line: lineOf(award, "insertAward({") },
        ],
        files: [
          { path: award, text: "`award()` now asks for the room that is left and gives only that much", main: true },
          { path: limits, text: "New: the limit of 500 and what counts as one day", main: true },
          { path: db, text: "New query for the sum of one day; every award is saved with its day", main: true },
          { path: "migrations/014_award_day.sql", text: "Adds the column `day` to `awards` and fills it for old rows", main: true },
          { path: "src/rewards/award.test.ts", text: "Tests for 480 + 50 and for a full day", main: false },
          { path: "src/types.ts", text: "The type `Award` gets `day`", main: false },
          { path: "config/default.json", text: "The limit as a setting that nothing reads yet", main: false },
        ],
        risks: ["The migration has to run **before** the new code goes live, else every award fails because the column `day` is missing.", "Filling the old rows locks the `awards` table for as long as it runs."],
        verdict: "Good and small change. Please fix the two awards at the same moment before it is merged; the rest can come later.",
        comments: [
          { path: award, line: lineOf(award, "const today = await pointsOn"), text: "Two awards at the same moment both read 480 here and both give 20, so the user ends at 520. Read the sum and save the award in one transaction, with a lock on the user." },
          { path: limits, line: lineOf(limits, "DAILY_LIMIT = 500"), text: "`config/default.json` has the same number as `rewards.dailyLimit`, but nothing reads it. Use the setting here or take it out there." },
        ],
      };
    }
    const all = files.map((f, n) => ({ path: f.path, text: n === 0 ? "The change itself" : "Follows from it", main: n === 0 }));
    const [first] = files;
    const added = first?.lines.filter((l) => l.added) ?? [];
    const small = files.length > 0 && files.length <= 3 && /streak|typo/i.test(asked);
    return {
      what: `It changes ${files.length === 1 ? "one file" : `${files.length} files`}. ${small ? "What people see is a little clearer; nothing is counted differently." : "The totals are now worked out in one place."}`,
      logic: first ? [{ title: "The new lines", text: `Everything happens in \`${first.path.split("/").at(-1)}\`; who calls it does not change.`, path: first.path, line: added[0]?.line ?? 0 }] : [],
      files: all,
      risks: [],
      verdict: small ? "Looks good, can be merged." : "Good change. Two things to fix before it is merged.",
      comments: small || !first ? [] : [{ path: first.path, line: added[0]?.line ?? 1, text: "This breaks when the list is empty: the total becomes NaN. Start from 0." }, { path: first.path, line: added.at(-1)?.line ?? 2, text: "The same number stands in limits.ts. Use that one." }],
    };
  },
  meeting: () => ({
    about: "The export of the weekly report stops for big customers. The team chose how to fix it.",
    decided: [{ text: "The CSV is written row by row and sent as a stream.", at: "00:05:10" }, { text: "The columns stay as they are, because finance reads the file with a script.", at: "00:05:10" }],
    open: [{ text: "Does the file need a line that says it was cut off?", at: "00:05:10" }],
    todo: [{ who: "Omar Haddad", text: "Builds the stream and a test for commas in names, until Thursday.", at: "00:10:02" }, { who: "Abdullah K", text: "Asks finance about the cut-off line.", at: "" }],
  }),
  automation: (asked) => {
    const said = /<sentence>\n([\s\S]*?)<\/sentence>/.exec(asked)?.[1].trim() ?? "";
    if (/merge it|deploy/i.test(said)) return { possible: false, said: "It never merges or deploys. It can tell you when a pull request is ready to merge instead." };
    if (/label/i.test(said)) return { possible: true, said: "When one of your tickets gets the label bug, Coder looks for the cause and writes a failing test.", title: "When a ticket gets the label bug", what: "Find the cause of the bug and write a test that fails because of it. Don't fix it.", start: "label", label: "bug", agent: "coder", stop: "push", opensPull: false };
    if (/remind/i.test(said)) return { possible: true, said: "When your pull request waits 3 days for a review, you get a reminder.", title: "When my pull request waits 3 days", what: "Ask somebody for a review.", start: "waiting", waitDays: 3, agent: "" };
    return { possible: true, said: "Every Monday at 09:00, Coder updates the packages and opens a pull request.", title: "Every Monday, update packages", what: "Update the packages to their newest version that doesn't break anything, and run the tests.", start: "time", days: [1], at: "09:00", agent: "coder", stop: "push", opensPull: true };
  },
  "fold-notes": (asked) => {
    const path = /path: (\S+overview\.md)\n([\s\S]*?)<\/page>/.exec(asked);
    const note = /<notes>\n- (.*)/.exec(asked)?.[1] ?? "";
    return { said: "One line in the overview is new.", pages: path ? [{ path: path[1], text: `${path[2].trimEnd()}\n\n${note}\n` }] : [] };
  },
};

export const fakeAnswer = (title, asked) => ANSWERS[title]?.(asked) ?? null;

/** Does something for each comment of a review in the folder it is in: all but the last are committed. */
export function fakeFix(text) {
  const places = [...text.matchAll(/^(\S+), line (\d+): (.*)$/gm)].filter(([, path]) => existsSync(path));
  for (const [i, [, path, line, said]] of places.entries()) {
    const rows = readFileSync(path, "utf8").split("\n");
    rows.splice(Number(line) - 1, 0, `// Changed: ${said.split(/[.,]/)[0]}`);
    writeFileSync(path, rows.join("\n"));
    if (i === places.length - 1 && i > 0) break;
    execFileSync("git", ["-c", "user.name=Coder", "-c", "user.email=coder@example.com", "commit", "-qam", `Fix ${path.split("/").at(-1)}: ${said.split(/[.,]/)[0].slice(0, 60)}`]);
  }
  return places.length === 0 ? "I found nothing to change." : `Done: ${places.map(([, path]) => path).join(" and ")}. The tests pass.`;
}
