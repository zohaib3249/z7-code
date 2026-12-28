// With "Agents may do everything": what is still closed, tried with real programs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockAround, locked } from "./lock.ts";

test("all is open but the app itself", { skip: process.platform !== "darwin" }, async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-free-")));
  const data = join(top, "data");
  const copy = join(data, "worktrees/shop/a");
  for (const f of [copy, `${data}-accounts/one`, join(top, "elsewhere")]) mkdirSync(f, { recursive: true });
  for (const f of [join(data, "z7.db"), join(data, "sign-ins.key"), join(top, "elsewhere/.env")]) writeFileSync(f, "x");
  const app = createServer((_, r) => r.end("app")).listen(0, "127.0.0.1");
  const other = createServer((_, r) => r.end("other")).listen(0, "127.0.0.1");
  await new Promise((r) => setTimeout(r, 50));
  const port = (s: typeof app) => (s.address() as AddressInfo).port;
  lockAround(data, port(app));
  t.after(() => (app.close(), other.close(), rmSync(top, { recursive: true, force: true })));
  const run = (command: string) => {
    const [program, args] = locked("/bin/sh", ["-c", command], { env: process.env, cwd: copy, open: [copy], closed: { roots: [], rules: [], free: true } });
    return spawnSync(program, args, { cwd: copy, encoding: "utf8", timeout: 20_000 });
  };
  const good = (c: string) => assert.equal(run(c).status, 0, `${c}: ${run(c).stderr}`);
  const bad = (c: string) => assert.notEqual(run(c).status, 0, c);
  good("echo a > here.txt");
  good(`cat '${top}/elsewhere/.env' && echo b > '${top}/elsewhere/new'`);
  good("ps -p $$ > /dev/null");
  good("sudo -h > /dev/null 2>&1; [ $? -ne 126 ]");
  bad(`cat '${data}/z7.db'`);
  bad(`cat '${data}/sign-ins.key'`);
  bad(`echo c > '${data}/z7.db'`);
  bad(`mv '${data}' '${top}/moved'`);
  bad(`echo c > '${data}-accounts/one/x'`);
  assert.ok(existsSync(join(data, "z7.db")));
  // The page of the app can't be reached, another program's can. Without blocking the server here: curl runs beside.
  const { exec } = await import("./exec.ts");
  const ask = async (p: number) => {
    const [program, args] = locked("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${p}/`], { env: process.env, open: [copy], closed: { roots: [], rules: [], free: true } });
    return (await exec(program, args)).stdout;
  };
  assert.deepEqual([await ask(port(other)), await ask(port(app))], ["other", ""]);
});
