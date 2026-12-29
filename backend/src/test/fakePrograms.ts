import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { homedir, tmpdir } from "node:os";
import { lockAround } from "../lib/lock.ts";
import { realPath } from "../lib/realPath.ts";
import { OtherPrograms, type OthersDeps } from "../providers/others/provider.ts";
import type { OtherProgram } from "../providers/others/programs.ts";

export const program = (id: "opencode" | "codex" | "grok", more: Partial<OtherProgram> = {}): OtherProgram => ({
  id,
  command: process.execPath,
  // Where it may be read: this repo is closed for it.
  args: ({ home }) => [join(home, "../fakeProgram.mjs"), id === "codex" ? "codex" : "acp"],
  speaks: id === "codex" ? "codex" : "acp",
  signIn: `${id} login`,
  env: () => ({}),
  keeps: ({ home }) => [join(home, ".fake")],
  asks: true,
  shows: (tool) => (id === "codex" ? `mcp__z7__${tool}` : `z7_${tool}`),
  ...more,
});

/** Stand-ins for OpenCode (it speaks the Agent Client Protocol) and Codex, in a home of their own. */
export function fakePrograms(t: TestContext, deps: Partial<OthersDeps> = {}) {
  const root = realPath(mkdtempSync(join(tmpdir(), "programs-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const work = join(root, "work");
  const dataDir = join(root, "data");
  for (const f of [join(home, ".fake"), work, dataDir]) mkdirSync(f, { recursive: true });
  copyFileSync(join(import.meta.dirname, "fakeProgram.mjs"), join(root, "fakeProgram.mjs"));
  lockAround(dataDir, 0);
  const others = new OtherPrograms({ dataDir, home, programs: [program("opencode"), program("codex")], env: { PATH: process.env.PATH, HOME: homedir(), ANTHROPIC_API_KEY: "not-theirs" }, helloMs: 3_000, asksWithinMs: 200, ...deps });
  return { root, home, work, dataDir, others, /** `signed-out` or `silent`. */ make: (what: string) => writeFileSync(join(home, ".fake", what), "") };
}
