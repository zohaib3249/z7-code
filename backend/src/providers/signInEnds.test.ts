import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentPrograms, type AgentProgramsDeps } from "./programs.ts";

test("a program that goes on after the sign-in is ended by the app; an old sign-in doesn't count, and others end by themselves", async () => {
  for (const [stays, change, closes] of [[true, true, true], [true, false, false], [false, true, false]] as const) {
    let mark = "old";
    const closed: string[] = [];
    let end!: (code: number) => void;
    const ended = new Promise<number>((r) => (end = r));
    const programs = new AgentPrograms({
      settings: { get: () => ({ otherPrograms: [], hiddenModels: [], ownModels: [] }), update: () => {} },
      changes: { tell: () => {} },
      claude: async () => ({ status: null, version: null }),
      others: { ids: () => ["gemini"], signIn: () => "gemini", signInStays: () => stays, look: async () => ({ state: "signed-out", says: null, command: "gemini", version: null, models: [] }) },
      accounts: { can: () => true, nameOf: () => "x", vars: () => ({}), of: () => "main", look: async () => {}, keep: async () => {}, lookAgain: () => {}, mark: async () => mark },
      terminals: { run: async () => ({ id: "t", ended }), closeOf: async (key: string) => (closed.push(key), end(0)) },
      signInLookMs: 10,
    } as unknown as AgentProgramsDeps);
    await programs.signInTo("gemini", "main", 80, 12);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(closed, []);
    if (change) mark = "new";
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(closed.length, closes ? 1 : 0);
    end(0);
  }
});
