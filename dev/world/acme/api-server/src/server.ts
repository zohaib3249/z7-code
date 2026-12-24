import { createServer } from "node:http";
import { allowed } from "./limits.ts";
import { report } from "./reports.ts";

const port = Number(process.env.PORT ?? 3001);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const user = req.headers["x-user"]?.toString() ?? "nobody";
  const send = (code: number, value: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (!allowed(user, Date.now())) return send(429, { message: "Too many requests. Try again in a minute." });
  if (url.pathname === "/reports") return send(200, await report(user));
  send(404, { message: "There is nothing here." });
}).listen(port, "127.0.0.1", () => console.log(`api-server on http://127.0.0.1:${port}`));
