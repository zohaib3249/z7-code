// A real client for the user's MCP servers, for the stand-in Claude: the real one connects to them itself.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const HELLO = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version: "1" } };
const WAIT_MS = 5_000;

/** Connects, does the one thing, and leaves nothing running. Throws when the server doesn't work. */
async function once(to, method, params) {
  const line = to.type === "stdio" ? overProgram(to) : overWeb(to);
  try {
    await line({ id: 1, method: "initialize", params: HELLO });
    await line({ method: "notifications/initialized" });
    return await line({ id: 2, method, params });
  } finally {
    line.end();
  }
}
export const reaches = (to) => once(to, "ping", {}).then(() => true, (err) => /not known/.test(err.message));
export const callTool = async (to, name, args) => {
  const { content, isError } = await once(to, "tools/call", { name, arguments: args });
  return { text: content.map((c) => c.text).join(""), failed: isError === true };
};

const resultOf = ({ result, error }) => {
  if (error) throw new Error(error.message);
  return result;
};

function overProgram({ command, args, env }) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  let waits = null;
  const gone = (why) => waits?.reject(new Error(why));
  child.on("error", (err) => gone(err.message));
  child.on("exit", () => gone("it ended"));
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (l) => l.startsWith("{") && waits?.resolve(JSON.parse(l)));
  const send = async (message) => {
    const reply = message.id === undefined ? null : new Promise((resolve, reject) => (waits = { resolve, reject }, setTimeout(() => gone("no answer in time"), WAIT_MS).unref()));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    return reply && resultOf(await reply);
  };
  send.end = () => child.kill();
  return send;
}

function overWeb({ url, headers = {} }) {
  let session;
  const send = async (message) => {
    const res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(WAIT_MS), headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...message }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    session = res.headers.get("mcp-session-id") ?? session;
    const text = await res.text();
    if (message.id === undefined) return null;
    const replies = text.startsWith("{") ? [text] : [...text.matchAll(/^data: ?(.*)$/gm)].map((m) => m[1]);
    return resultOf(replies.map((r) => JSON.parse(r)).find((r) => r.id === message.id));
  };
  send.end = () => {};
  return send;
}
