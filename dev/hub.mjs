// The git part of the made-up GitHub: clone, fetch and push over http, for the repos in a folder.
// node hub.mjs <folder> <port>, then git clone http://127.0.0.1:<port>/github.com/acme/web-app.git
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";

const root = resolve(process.argv[2]);
const port = Number(process.argv[3] ?? 4395);

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const git = spawn("git", ["http-backend"], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      REQUEST_METHOD: req.method,
      PATH_INFO: decodeURIComponent(url.pathname),
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      ...(req.headers["content-length"] ? { CONTENT_LENGTH: req.headers["content-length"] } : {}),
      HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
      HTTP_GIT_PROTOCOL: req.headers["git-protocol"] ?? "",
      REMOTE_USER: "somebody",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  git.stdin.on("error", () => {});
  req.pipe(git.stdin);
  res.on("close", () => git.kill());
  // What it says first are the headers, then an empty line.
  let head = Buffer.alloc(0);
  git.stdout.on("data", function first(part) {
    head = Buffer.concat([head, part]);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    git.stdout.off("data", first);
    const headers = head.subarray(0, end).toString().split("\r\n").map((l) => l.split(/:\s*/, 2));
    const status = headers.find(([name]) => name === "Status")?.[1] ?? "200";
    res.writeHead(Number.parseInt(status, 10), Object.fromEntries(headers.filter(([name]) => name !== "Status")));
    res.write(head.subarray(end + 4));
    git.stdout.pipe(res);
  });
  git.on("close", () => !res.headersSent && res.writeHead(500).end());
}).listen(port, "127.0.0.1", () => console.log(`Git for trying things: http://127.0.0.1:${port} (${root})`));
