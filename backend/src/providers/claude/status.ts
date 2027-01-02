import { commandLine } from "../../lib/shellLine.ts";
import { createRequire } from "node:module";
import { exec } from "../../lib/exec.ts";
import type { SetupView } from "../../../../shared/work.ts";
import { claudeEnv } from "./env.ts";

/** The Claude Code that chats run: the one given, else the one that comes with the app. Null = not there. */
export function claudeExecutable(given: string | undefined): string | null {
  if (given !== undefined) return given;
  try {
    const sdk = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk");
    return createRequire(sdk).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude${process.platform === "win32" ? ".exe" : ""}`);
  } catch {
    return null;
  }
}

/** A script (the stand-in for tests) is started with node. */
const started = (path: string): [string, string[]] => (/\.[mc]?js$/.test(path) ? [process.execPath, [path]] : [path, []]);

export async function claudeVersion(given: string | undefined): Promise<string | null> {
  const path = claudeExecutable(given);
  if (path === null) return null;
  const [command, first] = started(path);
  return /^\d+(\.\d+)+/.exec((await exec(command, [...first, "--version"], { timeoutMs: 20_000 })).stdout.trim())?.[0] ?? null;
}

/** The command that signs in, for the user's shell. */
export async function claudeSignIn(given: string | undefined): Promise<string | null> {
  const path = claudeExecutable(given);
  if (given !== undefined) return commandLine([...started(given).flat(), "auth", "login"]);
  return path === null ? null : commandLine([(await exec("claude", ["--version"], { timeoutMs: 20_000 })).missing ? path : "claude", "auth", "login"]);
}

/** Asks Claude Code itself; no message is sent to Claude. */
export async function claudeStatus(given: string | undefined, source: NodeJS.ProcessEnv = process.env): Promise<SetupView["claude"]> {
  const path = claudeExecutable(given);
  if (path === null) return { state: "missing", command: "pnpm install" };
  const [command, first] = started(path);
  const r = await exec(command, [...first, "auth", "status", "--json"], { env: claudeEnv(source, "setup"), timeoutMs: 20_000 });
  if (r.missing) return { state: "missing", command: "pnpm install" };
  const signIn = (await claudeSignIn(given))!;
  try {
    const { loggedIn, email } = JSON.parse(r.stdout) as { loggedIn?: unknown; email?: unknown };
    if (loggedIn === true) return { state: "ok", name: typeof email === "string" ? email : null };
    if (loggedIn === false) return { state: "signed-out", command: signIn };
  } catch {
    // said below
  }
  return { state: "unknown", command: signIn };
}
