// Types only: the frontend reads them through shared/team.ts.

/** A setting of a program, or a header of a web address. */
export interface ToolValue {
  name: string;
  /** Kept in the Keychain. */
  secret: boolean;
  /** Null for a secret: from the server "there is one", to the server "keep it". */
  value: string | null;
}

export interface ToolServerFields {
  name: string;
  /** When agents should use it, in a line. */
  about: string;
  /** The repos it is on for. Null = every repo. */
  repos: string[] | null;
  /** Names of the agents that may use it. Null = every agent. */
  agents: string[] | null;
  kind: "program" | "address";
  /** The program with its words, for `program`. */
  command: string;
  args: string[];
  url: string;
  values: ToolValue[];
}

export interface ToolTest {
  ok: boolean;
  /** What went wrong and what to do, or how many tools there are. */
  message: string;
  tools: { name: string; about: string }[];
  at: string;
}

/** One use of a server in a chat. */
export interface ToolCall {
  id: string;
  threadId: string;
  /** The title of the chat. */
  chat: string;
  tool: string;
  state: "worked" | "failed" | "running" | "stopped";
  /** What it answered when it failed. */
  problem: string | null;
  at: string;
}

export interface ToolCalls {
  /** The newest first, not all of them. */
  calls: ToolCall[];
  worked: number;
  failed: number;
}

export interface ToolServer extends ToolServerFields {
  id: string;
  on: boolean;
  tested: ToolTest | null;
  /** The plugin it came with, by id. */
  plugin: string | null;
}

export interface ToolServerList {
  servers: ToolServer[];
  /** Named in the team's list (MCP.md) but not set up here. */
  notSetUp: { name: string; about: string }[];
  /** What nobody filled in yet, by the id of the server. Those are off. */
  needs: Record<string, string[]>;
}

/** What a chat's process is started with; the secrets are looked up at the last moment. */
export interface SessionTool {
  id: string;
  name: string;
  about: string;
  /** Another one after each change. */
  version: string;
}
