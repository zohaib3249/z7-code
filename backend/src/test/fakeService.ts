import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface Heard {
  path: string;
  headers: IncomingHttpHeaders;
  body: { model?: string; messages?: { role: string; content: unknown }[]; tools?: { function?: { name: string } }[] };
}
type Answer = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> };

/** Stands in for a service with models. It lists what `lists` says, and answers in the ways of OpenAI, Anthropic and Google. */
export async function fakeService(t: TestContext, lists: (heard: Heard) => Answer = () => ({ json: { data: [{ id: "small" }] } })) {
  const heard: Heard[] = [];
  /** By model: it fails with this. */
  const fails = new Map<string, [number, string]>();
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      const now: Heard = { path: req.url!, headers: req.headers, body: text === "" ? {} : (JSON.parse(text) as Heard["body"]) };
      heard.push(now);
      const give = ({ status = 200, json, text: plain, headers = {} }: Answer) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(plain ?? JSON.stringify(json));
      if (req.method === "GET") return give(lists(now));
      const fail = fails.get(now.body.model ?? "");
      if (fail) return give({ status: fail[0], json: { error: { message: fail[1] } } });
      const events = answer(now);
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of events) res.write(`${typeof e === "object" && "type" in e ? `event: ${String(e.type)}\n` : ""}data: ${JSON.stringify(e)}\n\n`);
      res.end(now.path.endsWith("/chat/completions") ? "data: [DONE]\n\n" : "");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => (server.closeAllConnections(), server.close()));
  return { heard, fails, port: (server.address() as AddressInfo).port, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

/** "RUN: …" in the last message = it wants to run that, then says what came out. "CALL: name {…}" = the same with any tool. */
function answer({ path, body }: Heard): Record<string, unknown>[] {
  if (path.endsWith("/messages")) return [{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello like Anthropic" } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" }];
  if (path.includes("GenerateContent")) return [{ candidates: [{ content: { role: "model", parts: [{ text: "Hello like Google" }] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } }];
  if (path.endsWith("/responses")) {
    const item = { id: "i", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Hello like OpenAI", annotations: [] }] };
    const response = { id: "r", object: "response", created_at: 1, model: body.model, status: "completed", output: [item], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
    return [{ type: "response.created", response: { ...response, status: "in_progress", output: [] } }, { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } }, { type: "response.content_part.added", item_id: "i", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }, { type: "response.output_text.delta", item_id: "i", output_index: 0, content_index: 0, delta: "Hello like OpenAI" }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response }];
  }
  const part = (delta: object, finish_reason: string | null = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] });
  const last = body.messages?.at(-1);
  const wants = last?.role === "user" ? /RUN: ([^"\\]+)/.exec(JSON.stringify(last.content))?.[1] : undefined;
  const shell = body.tools?.find((x) => /^(shell|bash)$/.test(x.function?.name ?? ""))?.function?.name;
  const uses = (name: string, args: string) => [part({ role: "assistant", tool_calls: [{ index: 0, id: `call_${body.messages!.length}`, type: "function", function: { name, arguments: args } }] }), part({}, "tool_calls")];
  if (wants && shell) return uses(shell, JSON.stringify({ command: wants, description: "Try it" }));
  const text = typeof last?.content === "string" ? last.content : ((last?.content ?? []) as { text?: string }[]).map((p) => p.text ?? "").join("\n");
  const [, tool, args] = (last?.role === "user" && /CALL: (\S+) (\{.*\})/.exec(text)) || [];
  if (tool && args) return uses(tool, args);
  return [part({ role: "assistant", content: last?.role === "tool" ? `It said: ${typeof last.content === "string" ? last.content : JSON.stringify(last.content)}` : "Hello from the service" }), part({}, "stop"), { ...part({}), choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } }];
}
