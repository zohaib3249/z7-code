// LIVE: two small real Claude turns in one session. Run by hand: pnpm -C backend live:record
// Saves every message Claude Code sends, with personal data removed, for the mapping tests.
import { existsSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeProvider } from "../src/providers/claude/provider.ts";
import type { ClaudeSession } from "../src/providers/claude/session.ts";
import { ask, sessionOptions } from "../src/test/fakeClaude.ts";
import { liveRepo } from "../src/test/liveRepo.ts";

const target = fileURLToPath(new URL("../src/test/recordings/claude-two-turns.json", import.meta.url));
const repo = liveRepo();
const opts = sessionOptions({ cwd: repo.dir, model: { model: process.env.Z7_LIVE_MODEL ?? "haiku", effort: "low" } });
const turns: SDKMessage[][] = [];

const session = (await new ClaudeProvider().openSession(opts)) as ClaudeSession;
session.on("raw", (m) => turns.at(-1)?.push(m));
const pid = session.pid;
try {
  for (const text of [
    "Read note.txt with the Read tool. Then reply with only the word it names.",
    "Use the Bash tool once to run: touch made.txt. If it is refused, say so in one short sentence.",
  ]) {
    turns.push([]);
    const done = (await ask(session, text)).at(-1);
    console.log(done, "same process:", session.pid === pid);
  }
  console.log("made.txt created:", existsSync(join(repo.dir, "made.txt")), "(must be false: nobody approved it)");
} finally {
  await session.close();
  repo.cleanup();
}

/** `partial_json` holds the tool input in pieces, so a folder name in it can't be found and replaced. */
const DROPPED = new Set(["signature", "partial_json", "credential_expires_at"]);

const text = JSON.stringify(scrub(turns), null, 1);
for (const secret of [homedir(), userInfo().username, repo.dir, opts.nativeSessionId]) {
  if (text.includes(secret)) throw new Error("personal data left in the recording; nothing was saved");
}
if (/[\w.+-]+@[\w-]+\.\w+/.test(text)) throw new Error("an email address is left in the recording; nothing was saved");
writeFileSync(target, `${text}\n`);
console.log(`saved ${turns.map((t) => t.length).join(" + ")} messages to ${target}`);

/** Same shape and order, but no folders, ids, account limits or signatures of this computer's user. */
function scrub(value: unknown): unknown {
  const ids = new Map<string, string>();
  const text = (s: string) =>
    s
      .replaceAll(repo.dir, "/repo")
      .replaceAll(repo.dir.replace(/[^a-zA-Z0-9]/g, "-"), "-repo")
      .replaceAll(homedir(), "/home/user")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b(?:msg|toolu|req)_[A-Za-z0-9]+/g, (id) => {
        if (!ids.has(id)) {
          const n = ids.size + 1;
          const prefix = /^[a-z]+_/.exec(id)?.[0];
          ids.set(id, prefix ? `${prefix}${n}` : `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
        }
        return ids.get(id)!;
      });
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== "object" || v === null) return v;
    const o = v as Record<string, unknown>;
    const kept =
      o.type === "system" && o.subtype === "init"
        ? { type: o.type, subtype: o.subtype, model: o.model, permissionMode: o.permissionMode, apiKeySource: o.apiKeySource, claude_code_version: o.claude_code_version, session_id: o.session_id, uuid: o.uuid }
        : o.type === "rate_limit_event"
          ? { ...o, rate_limit_info: { status: "allowed" } }
          : o;
    return Object.fromEntries(Object.entries(kept).map(([k, x]) => [k, DROPPED.has(k) ? "" : walk(x)]));
  };
  return walk(value);
}
