// Run as its own process by lib/quit.test.ts: one live (fake) Claude that runs a command, and the real quit code.
// Argument: how long closing takes in ms, or "never".
import { ClaudeSession } from "../providers/claude/session.ts";
import { quitOnSignals } from "../lib/quit.ts";
import { FAKE_CLAUDE, reply, sessionOptions } from "./fakeClaude.ts";

const closing = process.argv[2]!;
const session = await ClaudeSession.open(sessionOptions(), {
  // Ignores a closed input and SIGTERM, so only a kill ends it.
  env: { ...process.env, FAKE_CLAUDE_BOOT: "ignore-eof" },
  managedMcp: false,
  executable: FAKE_CLAUDE,
  killAfterMs: 100,
});
const command = Number(await reply(session, "grandchild"));
quitOnSignals(async () => {
  console.log("closing");
  if (closing === "never") return new Promise(() => {});
  await new Promise((r) => setTimeout(r, Number(closing)));
  await session.close();
});
console.log(JSON.stringify([session.pid, command]));
