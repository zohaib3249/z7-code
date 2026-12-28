// The made-up server of the page "Servers": the sshd of this Mac, run as the user on 127.0.0.1, with keys of its own.
// What it says about itself (services, ports, disks) is from backend/src/servers/test/fakeLinux.ts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeLinux } from "../backend/src/servers/test/fakeLinux.ts";
import { throwawaySshd } from "../backend/src/servers/test/sshd.ts";

const [folder, port] = process.argv.slice(2) as [string, string];
if (!folder.endsWith("/.z7-code-dev/try/servers")) throw new Error("Start this with `pnpm try`.");
// A home of its own, so nothing of the real one is looked at or changed by accident.
const home = join(folder, "home");
mkdirSync(join(home, "shop/config"), { recursive: true });
mkdirSync(join(home, "backups"), { recursive: true });
for (const [name, text] of Object.entries({ "shop/config/nginx.conf": "server {\n  listen 80;\n  server_name shop.example.com;\n}\n", "shop/server.js": 'import { createServer } from "node:http";\n\ncreateServer((_, res) => res.end("hello")).listen(8080);\n', "deploy.sh": "#!/bin/sh\nset -e\necho deploying\n", "notes.txt": "Backups run at 03:00.\n", ".hidden": "x\n" })) writeFileSync(join(home, name), text);
writeFileSync(join(home, "backups/shop.tar"), Buffer.alloc(3_000_000, 7));
await throwawaySshd({ at: folder, onPort: Number(port), home, more: [`${fakeLinux(join(folder, "linux")).env} HOME="${home}"`] });
process.once("SIGTERM", () => process.exit(0));
setInterval(() => {}, 60_000);
