// Saved servers and commands for the page "Servers", put in before the backend starts.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { readConfig } from "../backend/src/config.ts";
import { openDb } from "../backend/src/db.ts";
import { Changes } from "../backend/src/lib/changes.ts";
import { dbFile } from "../backend/src/lib/oldName.ts";
import { Commands } from "../backend/src/servers/commands.ts";

const [folder, port] = process.argv.slice(2) as [string, string];
const config = readConfig();
if (!config.dataDir.endsWith("/.z7-code-dev/try/data")) throw new Error("Start this with `pnpm try`.");
const db = openDb(dbFile(config.dataDir));
const key = join(folder, "key.pem");
if (!existsSync(key)) throw new Error("The made-up server is not there yet.");
const add = db.prepare("INSERT INTO servers (id, fields_json, has_secret, host_key, created_at) VALUES (?, ?, 0, NULL, ?)");
for (const [name, group, host, at] of [["shop-web-1", "Production", "127.0.0.1", Number(port)], ["shop-web-2", "Production", "localhost", Number(port)], ["staging", "Test", "127.0.0.1", Number(port)], ["old-mail", "Test", "192.0.2.10", 22]] as const)
  add.run(randomUUID(), JSON.stringify({ name, group, host, port: at, user: userInfo().username, signIn: "key", key }), new Date().toISOString());
const commands = new Commands(db, new Changes());
commands.keep({ id: null, name: "Disk space", command: "df -h", servers: null });
commands.keep({ id: null, name: "Last lines of a service", command: "journalctl -u {{service}} -n 50 --no-pager", servers: null });
db.close();
