import { spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { gitBash } from "../lib/powershell.ts";
import { hider } from "./hide.ts";

// Claude Code runs each command through this (`hideScript` in hideScript.ts): what it writes goes on without passwords.
// The hook after a tool can't do that for a command that failed.

const line = process.argv[2] ?? "";
const given = /(?:^|[\s;&])eval ([\s\S]*)$/.exec(line)?.[1] ?? line;
const shell = /snapshot-(zsh|bash)-/.exec(line)?.[1] ?? /(zsh|bash)$/.exec(process.env.SHELL ?? "")?.[1] ?? "bash";
const { Z7_HIDE_IN: folders = "[]", ...env } = process.env;

const isOne = (() => {
  try {
    const [a, b] = [fstatSync(1), fstatSync(2)];
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
})();
// Both into one place: they stay in order.
// Windows: Claude Code runs its commands in Git's bash, and so does this.
const program = process.platform === "win32" ? (gitBash() ?? "bash.exe") : `/bin/${shell}`;
const child = spawn(program, ["-c", isOne ? `exec 2>&1\n${line}` : line], { env, stdio: ["inherit", "pipe", "pipe"], windowsHide: true });
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, () => child.kill(s));
const hide = hider(JSON.parse(folders) as string[], env);

/** Line by line, as a value could come in two pieces. What has no end yet, like a question, goes on after a moment. */
function pass(from: NodeJS.ReadableStream, to: NodeJS.WriteStream): () => void {
  const text = new StringDecoder("utf8");
  let rest = "";
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    if (rest !== "") to.write(hide(rest, given));
    rest = "";
  };
  from.on("data", (d: Buffer) => {
    clearTimeout(timer);
    rest += text.write(d);
    const end = rest.lastIndexOf("\n") + 1;
    if (end > 0) {
      to.write(hide(rest.slice(0, end), given));
      rest = rest.slice(end);
    }
    timer = setTimeout(flush, 500);
  });
  return () => {
    clearTimeout(timer);
    rest += text.end();
    flush();
  };
}
const ends = [pass(child.stdout, process.stdout), pass(child.stderr, process.stderr)];
const over = (code: number) => {
  for (const end of ends) end();
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
};
child.on("error", (err) => {
  console.error(`The command was not started: ${err.message}`);
  over(126);
});
child.on("exit", (code, signal) => {
  const done = () => over(code ?? (signal === "SIGKILL" ? 137 : 143));
  // Something it left running may hold the pipes open for good.
  const late = setTimeout(done, 300);
  child.on("close", () => (clearTimeout(late), done()));
});
