import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

// Cut off (a time limit around the tests, Ctrl-C, the runner killed), this process still has to end the usual way: only
// then does `providers/claude/spawn.ts` end the real Claude it started, which is in a group of its own.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(signal, () => process.exit(1));
const runner = process.ppid;
setInterval(() => process.ppid !== runner && process.exit(1), 1000).unref();

export interface ApiRequest {
  model: string;
  system?: unknown;
  messages: { role: string; content: unknown }[];
  tools?: { name: string; description?: string; input_schema?: unknown }[];
}
export type ApiBlock =
  | { text: string }
  | { tool: string; input: Record<string, unknown> }
  /** The safety check ends the reply here. */
  | { refusal: string };
/** What "Claude" does next. */
export type ApiAnswer = (request: ApiRequest) => ApiBlock[] | Promise<ApiBlock[]>;

/**
 * Stand-in for the service behind Claude Code, on this computer. With it the real Claude Code program runs in a test
 * and we see what it would have sent, without a call to Claude.
 */
export async function fakeClaudeApi(answer: ApiAnswer, /** How long it says the talk is; a high number makes Claude Code shorten it. */ inputTokens: () => number = () => 10) {
  const requests: ApiRequest[] = [];
  /** With which sign-in each of them came. */
  const signedAs: string[] = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end("{}");
    const request = JSON.parse(await bodyOf(req)) as ApiRequest;
    requests.push(request);
    signedAs.push(String(req.headers.authorization ?? req.headers["x-api-key"] ?? "nobody"));
    const id = `msg_${requests.length}`;
    const given = await answer(request);
    const refusal = given.find((b) => "refusal" in b);
    const blocks = given.filter((b) => !("refusal" in b));
    const usage = { input_tokens: inputTokens(), output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (data: { type: string } & Record<string, unknown>) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    send({ type: "message_start", message: { id, type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    blocks.forEach((b, index) => {
      if ("text" in b) {
        send({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
        send({ type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } });
      } else if ("tool" in b) {
        send({ type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${(calls += 1)}`, name: b.tool, input: {} } });
        send({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      }
      send({ type: "content_block_stop", index });
    });
    send({ type: "message_delta", delta: refusal ? { stop_reason: "refusal", stop_sequence: null, stop_details: { type: "refusal", category: refusal.refusal, explanation: null } } : { stop_reason: blocks.some((b) => "tool" in b) ? "tool_use" : "end_turn", stop_sequence: null }, usage });
    send({ type: "message_stop" });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    requests,
    signedAs,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))),
  };
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

/** All the words of a request, wherever they stand in it. */
export const wordsOf = (value: unknown): string => (typeof value === "string" ? value : Array.isArray(value) ? value.map(wordsOf).join("\n") : typeof value === "object" && value !== null ? Object.values(value).map(wordsOf).join("\n") : "");
