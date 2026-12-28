// Prints what every kind of chat is really given: `node dev/check.ts`. Ends with 1 when something is not connected.
// It starts the whole app in a throwaway home with a made-up Claude (backend/src/test/givenInChats.ts), so nothing of the user is touched.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { problemsOf, texts, toolsOf } from "../backend/src/test/connected.ts";
import { type ChatKind, type GivenChat, kindName, startApp } from "../backend/src/test/givenInChats.ts";

const MODES = ["auto", "brainstorm", "plan", "investigate", "debug"] as const;
const app = await startApp();
const got: { kind: ChatKind; g: GivenChat }[] = [];
const wrong: string[] = [];
try {
  const { agents } = await app.call("agents.list", { projectId: null });
  const kinds: ChatKind[] = [
    ...(["copy", "own", "none", "alone"] as const).flatMap((where) => MODES.map((mode) => ({ mode, agent: null, where }))),
    ...[...new Set(agents.map((a) => a.name))].map((agent) => ({ mode: "auto" as const, agent, where: "copy" as const })),
  ];
  for (const kind of kinds) got.push({ kind, g: await app.given(kind) });
} finally {
  await app.close();
}

const everywhere = [...new Set(got.flatMap(({ g }) => toolsOf(g).map((t) => t.name)))].sort();
const table = (head: string, rows: [string, (g: GivenChat) => string][]) => {
  const wide = Math.max(...rows.map(([name]) => name.length));
  console.log(`\n${head}\n${got.map(({ kind }, i) => `${String(i + 1).padStart(2)} = ${kindName(kind)}`).join("\n")}\n\n${" ".repeat(wide)} ${got.map((_, i) => String(i + 1).padStart(3)).join("")}`);
  for (const [name, cell] of rows) console.log(`${name.padEnd(wide)} ${got.map(({ g }) => cell(g).padStart(3)).join("")}`);
};
table("Tools (M = only the main agent, H = only helpers, x = both, - = given and nobody may use it)", everywhere.map((t) => [t, (g) => {
  if (!toolsOf(g).some((x) => x.name === t)) return "";
  const [main, ...helpers] = Object.values(g.may).map((may) => !may[t]);
  return main ? (helpers.includes(true) ? "x" : "M") : helpers.includes(true) ? "H" : "-";
}]));
/** By its heading or tag. The last part of a name in <…> is left out: it differs from chat to chat. */
const parts = (text: string) => [...new Set([...text.matchAll(/^(# .+|<(?:mode|context|repo_rules|rules)\b)/gm)].map((m) => m[1]!.slice(0, 70)))];
table("Parts of what the main agent is told", [...new Set(got.flatMap(({ g }) => parts(texts(g)[""]!)))].map((p) => [p, (g) => (parts(texts(g)[""]!).includes(p) ? "x" : "")]));
table("Size", [["thousand letters", (g) => String(Math.round(texts(g)[""]!.length / 1000))], ["helpers", (g) => String(Object.keys(g.start.agents ?? {}).length)]]);

for (const { kind, g } of got) for (const p of problemsOf(g, everywhere)) wrong.push(`${kindName(kind)}: ${p}`);
const read = (dir: string) => globSync("**/*.{ts,tsx}", { cwd: dir }).filter((f) => !/\.test\./.test(f)).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
const root = join(import.meta.dirname, "..");
const registered = new Set([...read(join(root, "backend/src")).matchAll(/\b(?:register|add)\(\s*"(\w+\.\w+)"/g)].map((m) => m[1]!));
for (const [, method] of read(join(root, "frontend/src")).matchAll(/\brequest\(\s*"(\w+\.\w+)"/g)) if (!registered.has(method!)) wrong.push(`the page calls ${method}, which nobody registers`);
console.log(wrong.length === 0 ? "\nEverything is connected." : `\nNot connected:\n${[...new Set(wrong)].map((w) => `- ${w}`).join("\n")}`);
process.exit(wrong.length === 0 ? 0 : 1);
