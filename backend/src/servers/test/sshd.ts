import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { ServerFields } from "../../../../shared/servers.ts";

export const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
const newKey = (path: string, word = "") => existsSync(path) || execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", word, "-C", "test", "-f", path]);
export const PASSPHRASE = "a 'pass' $phrase \\ü";

/** An sshd of its own on this computer, run as the user, with keys made for it. It lets in with `key` and `keyWithWord`. */
export async function throwawaySshd({ at, onPort, home, more = [] }: { at?: string; onPort?: number; /** Where one lands, in place of the real home. */ home?: string; /** Lines for its settings. */ more?: string[] } = {}) {
  const dir = at ?? mkdtempSync(join(tmpdir(), "z7-sshd-"));
  mkdirSync(dir, { recursive: true });
  const p = (n: string) => join(dir, n);
  newKey(p("host"));
  newKey(p("host2"));
  newKey(p("key.pem"));
  newKey(p("word.pem"), PASSPHRASE);
  writeFileSync(p("allowed"), [p("key.pem.pub"), p("word.pem.pub")].map((f) => execFileSync("/bin/cat", [f], { encoding: "utf8" })).join(""));
  chmodSync(p("allowed"), 0o600);
  const port = onPort ?? (await freePort());
  let child: ReturnType<typeof spawn> | undefined;
  let log = "";
  const start = async (host = "host") => {
    writeFileSync(p("conf"), [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${p(host)}`, `AuthorizedKeysFile ${p("allowed")}`, "PidFile none", "UsePAM no", "StrictModes no", "PasswordAuthentication no", "KbdInteractiveAuthentication no", `Subsystem sftp /usr/libexec/sftp-server${home ? ` -d ${home}` : ""}`, ...more, ""].join("\n"));
    log = "";
    child = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", p("conf")], { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr!.on("data", (d) => (log += d));
    for (let i = 0; !log.includes("Server listening"); i++) {
      if (i > 200) throw new Error(`sshd did not start: ${log}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const over = new Promise((r) => child!.once("exit", r));
    child.kill("SIGTERM");
    await over;
  };
  process.once("exit", () => child?.kill("SIGKILL"));
  await start();
  const fields = (patch: Partial<ServerFields> = {}): ServerFields => ({ name: "Test server", group: "", host: "127.0.0.1", port, user: userInfo().username, signIn: "key", key: p("key.pem"), ...patch });
  return { dir, port, pid: () => child!.pid!, log: () => log, start, stop, fields, copyKey: (to: string) => copyFileSync(p("key.pem"), to), cleanup: async () => { await stop(); rmSync(dir, { recursive: true, force: true }); } };
}
