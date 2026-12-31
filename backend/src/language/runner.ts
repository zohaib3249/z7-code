// Runs in a process of its own, inside the fence (`fenced.ts`): it loads the project's own ESLint and Prettier, which
// are programs of the repo. One JSON on each line in, one on each line out.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { RunnerAnswers, RunnerAsk } from "./linter.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const loaded = new Map<string, Promise<any>>();
function load(from: string, name: string): Promise<any> {
  const at = createRequire(join(from, "x.js")).resolve(name);
  const known = loaded.get(at) ?? import(pathToFileURL(at).href);
  loaded.set(at, known);
  return known;
}

/** Git leaves these out, which ESLint does not know. */
const NOT_OURS = ["**/.venv/**", "**/venv/**", "**/site-packages/**"];
const linters = new Map<string, Promise<any>>();
/** With the settings of this folder. */
function linter(folder: string, fix: boolean): Promise<any> {
  const key = `${folder} ${fix}`;
  let found = linters.get(key);
  if (!found) {
    found = load(folder, "eslint").then(async (m) => {
      const all = m.default ?? m;
      const flat = ["js", "mjs", "cjs", "ts", "mts", "cts"].some((e) => existsSync(join(folder, `eslint.config.${e}`)));
      const ESLint = all.loadESLint ? await all.loadESLint({ useFlatConfig: flat }) : all.ESLint;
      return new ESLint({ cwd: folder, fix, errorOnUnmatchedPattern: false, ...(flat ? { ignorePatterns: NOT_OURS } : { overrideConfig: { ignorePatterns: NOT_OURS } }) });
    });
    linters.set(key, found);
  }
  return found;
}

const rulesOf = (results: any[], eslint: any): Record<string, string> => {
  try {
    const meta = eslint.getRulesMetaForResults(results) as Record<string, any>;
    return Object.fromEntries(Object.entries(meta).flatMap(([id, m]) => (typeof m?.docs?.url === "string" ? [[id, m.docs.url as string]] : [])));
  } catch {
    return {};
  }
};
const short = (results: any[]) => results.filter((r) => r.messages.length > 0).map((r) => ({ path: r.filePath as string, messages: r.messages }));

async function answer(ask: RunnerAsk): Promise<unknown> {
  switch (ask.do) {
    case "lint": {
      const eslint = await linter(ask.folder, false);
      if (await eslint.isPathIgnored(ask.path)) return { messages: [], links: {} } satisfies RunnerAnswers["lint"];
      const results = await eslint.lintText(ask.text, { filePath: ask.path });
      return { messages: results[0]?.messages ?? [], links: rulesOf(results, eslint) } satisfies RunnerAnswers["lint"];
    }
    case "lintFix": {
      const eslint = await linter(ask.folder, true);
      if (await eslint.isPathIgnored(ask.path)) return { text: null } satisfies RunnerAnswers["lintFix"];
      const results = await eslint.lintText(ask.text, { filePath: ask.path });
      return { text: results[0]?.output ?? null } satisfies RunnerAnswers["lintFix"];
    }
    case "lintFiles": {
      const eslint = await linter(ask.folder, false);
      const results = await eslint.lintFiles(ask.files);
      return { files: short(results), links: rulesOf(results, eslint) } satisfies RunnerAnswers["lintFiles"];
    }
    case "format": {
      const m = await load(ask.folder, "prettier");
      const prettier = m.default ?? m;
      const ignore = [".gitignore", ".prettierignore"].map((n) => join(ask.root, n)).filter(existsSync);
      const about = await prettier.getFileInfo(ask.path, { ignorePath: ignore, resolveConfig: true });
      if (about.ignored || !about.inferredParser) return { text: null } satisfies RunnerAnswers["format"];
      const config = await prettier.resolveConfig(ask.path, { editorconfig: true });
      return { text: await prettier.format(ask.text, { ...config, filepath: ask.path }) } satisfies RunnerAnswers["format"];
    }
  }
}

// What a rule or a plugin prints would be read as an answer.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((...args: Parameters<typeof process.stderr.write>) => process.stderr.write(...args)) as typeof process.stdout.write;
process.on("uncaughtException", (err) => console.error(err));
process.on("unhandledRejection", (err) => console.error(err));

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const ask = JSON.parse(line) as RunnerAsk & { id: number };
    process.chdir(existsSync(ask.folder) ? ask.folder : dirname(ask.folder));
    void answer(ask).then(
      (ok) => write(`${JSON.stringify({ id: ask.id, ok })}\n`),
      (err: unknown) => write(`${JSON.stringify({ id: ask.id, error: String((err as Error)?.message ?? err).slice(0, 4000) })}\n`),
    );
  })
  .on("close", () => process.exit(0));
