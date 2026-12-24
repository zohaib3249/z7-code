import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runGit } from "./fakeGitHub.ts";

export const put = (at: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(at, name)), { recursive: true });
    writeFileSync(join(at, name), text);
  }
};

/**
 * Puts repos into the repo at `root`, which is on main: the submodules `fe` (on `dev`, a commit further than the outer
 * repo points to) and `be` (on `tests`), and `tool`, a plain repo that the outer one ignores.
 */
export function withInner(root: string, elsewhere: string): void {
  for (const name of ["fe", "be", "tool"]) {
    const from = join(elsewhere, `${name}-hub`);
    mkdirSync(from, { recursive: true });
    runGit(from, "init", "-q", "-b", "main");
    put(from, { "app.txt": `${name}\n`.repeat(9), "src/main.ts": `${name} main\n`, ".gitignore": ".venv\nnode_modules/\n.env\n" });
    runGit(from, "add", ".");
    runGit(from, "commit", "-qm", "first");
    if (name === "tool") runGit(root, "clone", "-q", from, "tool");
    else runGit(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", from, name);
  }
  put(root, { ".gitignore": "/tool/\n" });
  runGit(root, "add", ".");
  runGit(root, "commit", "-qm", "repos inside");
  runGit(join(root, "fe"), "switch", "-qc", "dev");
  put(join(root, "fe"), { "newer.txt": "on dev\n" });
  runGit(join(root, "fe"), "add", ".");
  runGit(join(root, "fe"), "commit", "-qm", "newer");
  runGit(join(root, "be"), "switch", "-qc", "tests");
}
