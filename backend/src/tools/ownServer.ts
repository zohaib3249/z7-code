import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";

/** A tool of the app itself. `run` returns what Claude reads; a thrown `OwnToolError` is told to Claude too. */
export interface OwnTool {
  name: string;
  about: string;
  /** Text fields it takes, each with what to put in. All of them are needed, except those in `mayTake`. */
  takes: Record<string, string>;
  mayTake?: Record<string, string>;
  /** In place of both, when it takes more than text (a JSON schema). `run` then checks what it is given. */
  shape?: Record<string, unknown>;
  /** In view from the start. Else Claude looks it up when it needs it. */
  always?: boolean;
  /** It changes things, so Claude Code asks as the chat's mode says. */
  changes?: boolean;
  run(given: Record<string, string>, /** Claude's id of this call. */ callId?: string, /** It is not wanted any more. */ signal?: AbortSignal): Promise<Said>;
}
/** What a tool gives back. `jpeg` = a picture, as base64. */
export type Said = string | { text: string; jpeg: string };
export class OwnToolError extends Error {}

export interface Message {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}
interface Wire {
  onmessage?: (message: Message) => void;
  start(): Promise<void>;
  send(message: unknown): Promise<void>;
  close(): Promise<void>;
}

/** What the app's own tools answer (Model Context Protocol), whichever way they are asked. */
export interface Answers {
  /** Undefined = it doesn't know this. */
  answer(message: Message): Promise<unknown>;
  /** A call that is not wanted any more. */
  cancel(id: unknown): void;
}

export function answersOf(name: string, tools: readonly OwnTool[]): Answers {
  const going = new Map<unknown, AbortController>();
  const answer = async ({ id, method, params = {} }: Message): Promise<unknown> => {
    if (method === "initialize") return { protocolVersion: params.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version: "1" } };
    if (method === "ping") return {};
    if (method === "tools/list") {
      return { tools: tools.map((t) => ({ name: t.name, description: t.about, annotations: { readOnlyHint: t.changes !== true }, ...(t.always ? { _meta: { "anthropic/alwaysLoad": true } } : {}), inputSchema: t.shape ?? { type: "object", properties: Object.fromEntries(Object.entries({ ...t.takes, ...t.mayTake }).map(([key, description]) => [key, { type: "string", description }])), required: Object.keys(t.takes) } })) };
    }
    if (method !== "tools/call") return undefined;
    const say = (text: string, isError = false) => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) return say("There is no tool with this name.", true);
    const given = (params.arguments ?? {}) as Record<string, unknown>;
    const missing = Object.keys(tool.takes).find((key) => typeof given[key] !== "string" || given[key] === "");
    if (missing) return say(`Give "${missing}": ${tool.takes[missing]}`, true);
    const stop = new AbortController();
    going.set(id, stop);
    try {
      const said = await tool.run(given as Record<string, string>, (params._meta as { "claudecode/toolUseId"?: string } | undefined)?.["claudecode/toolUseId"], stop.signal);
      if (typeof said === "string") return say(said);
      return { content: [{ type: "text", text: said.text }, { type: "image", data: said.jpeg, mimeType: "image/jpeg" }] };
    } catch (err) {
      if (!(err instanceof OwnToolError)) console.error(`the tool ${name} ${tool.name} failed`, err);
      return say(err instanceof OwnToolError ? err.message : "This did not work. Go on without it.", true);
    } finally {
      going.delete(id);
    }
  };
  return { answer, cancel: (id) => going.get(id)?.abort() };
}

/**
 * Tools that run inside the app, in the shape the Agent SDK takes. They only read, so Claude may use them without
 * asking, except those that say otherwise. One per Claude process. Other programs get them through `door.ts`.
 */
export function ownServer(name: string, tools: readonly OwnTool[]): McpSdkServerConfigWithInstance {
  const { answer, cancel } = answersOf(name, tools);
  let wire: Wire | null = null;
  const instance = {
    async connect(to: Wire) {
      wire = to;
      to.onmessage = (message) => {
        if (message.method === "notifications/cancelled") return cancel(message.params?.requestId);
        if (message.id === undefined || message.method === undefined) return;
        const { id } = message;
        void answer(message).then((result) => to.send(result === undefined ? { jsonrpc: "2.0", id, error: { code: -32601, message: "not known" } } : { jsonrpc: "2.0", id, result })).catch(() => {});
      };
      await to.start();
    },
    async close() {
      await wire?.close();
    },
  };
  return { type: "sdk", name, instance: instance as unknown as McpSdkServerConfigWithInstance["instance"] };
}
