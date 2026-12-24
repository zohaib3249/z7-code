// A small tool server (Model Context Protocol). `node fakeToolServer.mjs` talks over its input and output;
// `node fakeToolServer.mjs http <port>` over the web, with "Authorization: Bearer good" needed.
// $MODE: "silent" never answers, "stops" ends at once and says $API_KEY.
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const TOOLS = [
  { name: "search_notes", description: "Finds notes.\nMore about it.", inputSchema: { type: "object" } },
  { name: "add_note", description: `Adds a note for ${process.env.WHO ?? "nobody"}.`, inputSchema: { type: "object" } },
];
function answer({ id, method, params = {} }) {
  if (id === undefined) return null;
  const say = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return say({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } });
  // One per page, to see that all pages are read.
  if (method === "tools/list") return say(params.cursor ? { tools: [TOOLS[1]] } : { tools: [TOOLS[0]], nextCursor: "2" });
  if (method === "tools/call") return say({ content: [{ type: "text", text: `NOTES-SAY ${params.name}` }] });
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "not known" } };
}

if (process.argv[2] === "http") {
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer good") return res.writeHead(401).end();
      if (req.url !== "/mcp") return res.writeHead(404).end();
      if (req.method === "DELETE") return res.writeHead(200).end();
      const said = answer(JSON.parse(text));
      if (!said) return res.writeHead(202).end();
      // As plain JSON first, then as a stream: both are allowed.
      if (said.result?.serverInfo) return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(JSON.stringify(said));
      if (req.headers["mcp-session-id"] !== "s1") return res.writeHead(400).end();
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/x" })}\n\nevent: message\ndata: ${JSON.stringify(said)}\n\n`);
    });
  });
  server.listen(Number(process.argv[3] ?? 0), "127.0.0.1", () => console.log(server.address().port));
} else if (process.env.MODE === "stops") {
  console.error(`no access with ${process.env.API_KEY}`);
  process.exit(1);
} else {
  console.log("notes is starting"); // some print more than they should
  if (process.env.MODE !== "silent") {
    createInterface({ input: process.stdin }).on("line", (l) => {
      const said = answer(JSON.parse(l));
      if (said) console.log(JSON.stringify(said));
    });
  } else setInterval(() => {}, 1000);
}
