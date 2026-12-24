// A Postgres of its own for `pnpm try`: made the first time in the folder it is given, and gone with this process.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [folder, port, bin] = process.argv.slice(2);
const data = join(folder, "postgres");
if (!existsSync(join(data, "PG_VERSION"))) {
  const word = join(folder, "postgres.word");
  writeFileSync(word, "shop-secret\n", { mode: 0o600 });
  rmSync(data, { recursive: true, force: true });
  execFileSync(join(bin, "initdb"), ["-D", data, "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${word}`, "-E", "UTF8", "--locale=C", "--no-sync"], { stdio: "ignore" });
  rmSync(word);
}
const server = spawn(join(bin, "postgres"), ["-D", data, "-p", port, "-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "shared_buffers=32MB", "-c", "fsync=off"], { stdio: "inherit" });
server.on("exit", (code) => process.exit(code ?? 1));
// SIGINT = end now, also with somebody connected.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => server.kill("SIGINT"));
