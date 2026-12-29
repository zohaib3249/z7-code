import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const LAUNCH = `{
  // The way of an editor: comments, and commas at the end.
  "version": "0.2.0",
  "configurations": [
    { "name": "Django", "type": "debugpy", "request": "launch", "program": "\${workspaceFolder}/shop-be/manage.py", "cwd": "\${workspaceFolder}/shop-be", "args": ["runserver", "0.0.0.0:PORT_BE"], "django": true, "console": "integratedTerminal", "envFile": "\${workspaceFolder}/shop-be/.env" },
    { "name": "Worker", "type": "debugpy", "request": "launch", "module": "celery", "cwd": "\${workspaceFolder}/shop-be", "args": ["-A", "shop", "worker"], "console": "externalTerminal", "envFile": "\${workspaceFolder}/shop-be/.env", "env": { "PLACE": "\${workspaceFolderBasename}//x" } },
    { "name": "Beat", "type": "python", "request": "launch", "module": "celery", "cwd": "\${workspaceFolder}/shop-be", "args": ["-A", "shop", "beat"], },
    { "name": "Join Django", "type": "debugpy", "request": "attach", "connect": { "port": 5678 } },
    { "name": "This file", "type": "debugpy", "request": "launch", "program": "\${file}" },
  ],
  "compounds": [
    { "name": "Prep + Django + Worker", "preLaunchTask": "Prep", "configurations": ["Django", "Worker"], "stopAll": true },
    { "name": "Django + Worker", "configurations": ["Django", "Worker"], "stopAll": true },
    { "name": "Stack + join", "preLaunchTask": "Prep", "configurations": ["Join Django"] },
  ],
}
`;
const TASKS = `{ "version": "2.0.0", "tasks": [
  { "label": "Prep", "type": "shell", "command": "\${workspaceFolder}/scripts/prep.sh", "options": { "cwd": "\${workspaceFolder}" }, "presentation": { "panel": "dedicated", "focus": true } }
] }`;
/** Asks for windows in every way there is, and leaves a program running, as a tunnel would. */
const PREP = `#!/bin/bash
echo "prep begins"
osascript <<'APPLESCRIPT' 2>/dev/null
tell application "Terminal"
  do script "echo window-was-opened"
  activate
end tell
APPLESCRIPT
osascript -e 'tell application "iTerm2" to activate' || true
open -a Terminal "$PWD" 2>/dev/null
code . 2>/dev/null
open http://localhost:4040 || true
/usr/bin/open -a Terminal || true
nohup sleep 600 >/dev/null 2>&1 &
echo $! > prep.pid
[ -d web ] && (cd web && exec nohup python3 -m http.server --bind 127.0.0.1 0 >/dev/null 2>&1) &
[ -f prep-fails ] && exit 3
echo "prep done"
`;
const MANAGE = `
import os, sys, tiny
from http.server import BaseHTTPRequestHandler, HTTPServer
port = int(sys.argv[2].split(":")[-1]) if len(sys.argv) > 2 else 8000
print("django with tiny", tiny.VERSION, "in", sys.prefix, "key", os.environ.get("SHOP_KEY"), flush=True)
class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header("content-type", "text/html"); self.end_headers()
        self.wfile.write(("<html><head></head><body>django " + tiny.VERSION + " from " + str(self.headers.get("origin")) + " " + self.path + "</body></html>").encode())
    def log_message(self, *a): pass
HTTPServer(("127.0.0.1", port), Page).serve_forever()
`;
const CELERY = `
import os, sys, time, tiny
print("celery", sys.argv[-1], "with tiny", tiny.VERSION, "key", os.environ.get("SHOP_KEY"), "place", os.environ.get("PLACE"), flush=True)
while True: time.sleep(1)
`;
const NEXT = `#!/usr/bin/env node
const at = process.argv.indexOf("-p");
const port = Number(at < 0 ? process.env.PORT || 3000 : process.argv[at + 1]);
require("node:child_process").spawn("sleep", ["600"], { stdio: "ignore" });
require("node:http").createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<!doctype html><html><head><title>Shop</title></head><body><h1>Shop front</h1><p id=a>asking…</p><script>fetch('http://localhost:PORT_BE/api').then((r) => r.text()).then((t) => (document.querySelector('#a').innerHTML = t), () => (document.querySelector('#a').textContent = 'nobody'))</script></body></html>"); }).listen(port, "127.0.0.1", () => console.log("next on " + port));
`;

/**
 * A project like the ones people have: a parent repo with two repos in it as submodules, each with packages of its own, a
 * launch file, and a step before the start that opens windows. `be` = the port its backend always has.
 */
export function shopLike(top: string, { be = 8000, others = true }: { be?: number; others?: boolean } = {}) {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "pipe", encoding: "utf8" });
  const put = (path: string, text: string, mode?: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text.replaceAll("PORT_BE", String(be)));
    if (mode) chmodSync(path, mode);
  };
  const repo = (folder: string, files: Record<string, string>) => {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "-b", "main");
    for (const [path, text] of Object.entries(files)) put(join(folder, path), text, /^#!/.test(text) ? 0o755 : undefined);
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "First");
  };
  const venv = (folder: string, version: string) => {
    execFileSync("python3", ["-m", "venv", "--without-pip", join(folder, ".venv")]);
    const site = join(folder, ".venv/lib", readdirSync(join(folder, ".venv/lib"))[0]!, "site-packages");
    put(join(site, "tiny.py"), `VERSION = "${version}"\n`);
    put(join(site, "celery.py"), CELERY);
    put(join(folder, ".venv/bin/pytest"), `#!${join(folder, ".venv/bin/python")}\nimport sys, tiny; print("pytest", tiny.VERSION)\n`, 0o755);
  };
  const [root, from] = [join(top, "shop"), join(top, "remotes")];
  repo(join(from, "shop-be"), { "manage.py": MANAGE, "requirements.txt": "tiny==1\n", "tests/test_a.py": "", ".gitignore": ".venv/\n.env\n__pycache__/\n" });
  repo(join(from, "shop-fe"), { "package.json": JSON.stringify({ name: "shop-fe", scripts: { dev: "next dev", start: "next start" } }), "package-lock.json": "{}", "next.config.js": "module.exports = { api: 'http://localhost:PORT_BE' };\n", ".gitignore": "node_modules/\n" });
  repo(root, { "README.md": "Shop\n", "scripts/prep.sh": PREP, "scripts/seed.py": "import tiny, sys; print('seed', tiny.VERSION)\n", ".vscode/tasks.json": TASKS, ".gitignore": ".vscode/launch.json\nprep.pid\n", ...(others ? { "dash/server.py": "import tiny\nfrom fastapi import FastAPI\napp = FastAPI()\n", "dash/requirements.txt": "tiny==2\n", "dash/.gitignore": ".venv/\n" } : {}) });
  for (const name of ["shop-be", "shop-fe"]) git(root, "submodule", "add", "-q", join(from, name), name);
  git(root, "commit", "-qm", "Parts");
  put(join(root, ".vscode/launch.json"), LAUNCH);
  put(join(root, "shop-be/.env"), "SHOP_KEY=very-secret-value-1\nDEBUG=true\n");
  put(join(root, "shop-fe/node_modules/.bin/next"), NEXT, 0o755);
  venv(join(root, "shop-be"), "1.0-be");
  if (others) venv(join(root, "dash"), "2.0-dash");
  return { root, git: (...args: string[]) => git(root, ...args), put: (path: string, text: string) => put(join(root, path), text) };
}
