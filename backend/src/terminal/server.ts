import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { isFolder } from "../skills/files.ts";
import { remoteName } from "../skills/places.ts";
import { ownServer, type OwnTool } from "../tools/ownServer.ts";
import { connectionsTool } from "../rules/mapTool.ts";
import { RepoMap } from "../rules/repoMap.ts";

// `connections` for Claude Code outside of the app (`setup.ts` puts it in its settings). Claude Code starts it
// for each chat and talks with it over stdin and stdout. It only reads the skills repo and needs no running app.

const state = process.argv[2] ?? "";
const root = (): string | null => {
  try {
    const { root } = JSON.parse(readFileSync(state, "utf8")) as { root?: unknown };
    return typeof root === "string" && isFolder(root) ? root : null;
  } catch {
    return null;
  }
};
const folderOf = (repo: string): string | null => {
  const at = join(dirname(root() ?? "/"), repo);
  return isFolder(at) && remoteName(at)?.toLowerCase() === repo.toLowerCase() ? at : null;
};
const map = new RepoMap({ all: () => (root() === null ? [] : [{ place: "team" as const, root: root()! }]) });
// A chat of the app has it already.
const tools: OwnTool[] = process.env.Z7_AGENT_CHAT ? [] : [connectionsTool(map, folderOf)];

const lines = createInterface({ input: process.stdin });
const wire = {
  onmessage: undefined as ((message: unknown) => void) | undefined,
  start: async () => {
    lines.on("line", (line) => {
      try {
        wire.onmessage?.(JSON.parse(line));
      } catch {
        // not a message
      }
    });
  },
  send: async (message: unknown) => void process.stdout.write(`${JSON.stringify(message)}\n`),
  close: async () => lines.close(),
};
await (ownServer("z7-skills", tools).instance as unknown as { connect(to: typeof wire): Promise<void> }).connect(wire);
