import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempHome } from "../test/tempHome.ts";
import { guardCommand, SHOWS_SECRET_MESSAGE } from "./guards.ts";
import { hiddenIn, hider, secretsIn } from "./hide.ts";
import { hideScript } from "./hideScript.ts";

const ENV = `# made up
DB_PASSWORD="kite7Lantern!"
DATABASE_URL=postgres://shop:harbor%21Fox9@db.example:5432/shop
API_TOKEN=q8Zr1mPlx0Tn4Vb6 # of the test shop
POSTGRES_PASSWORD=postgres
PORT=5432
SECRET_KEY_FILE=/etc/shop/key
NODE_ENV=production
ANALYTICS=ab12cd34ef56gh78ij90kl12
`;
function repo() {
  const made = tempHome();
  const at = join(made.dir, "shop");
  mkdirSync(join(at, "api"), { recursive: true });
  writeFileSync(join(at, "api/.env"), ENV);
  writeFileSync(join(at, "api/.env.example"), "API_TOKEN=put-your-own-token-here-1\n");
  return { ...made, at };
}

test("what counts as a password in a settings file", () => {
  const found = secretsIn(ENV);
  assert.deepEqual(found.filter((k) => k.sure).map((k) => k.value).sort(), ["ab12cd34ef56gh78ij90kl12", "harbor!Fox9", "harbor%21Fox9", "kite7Lantern!", "q8Zr1mPlx0Tn4Vb6"].sort());
  assert.deepEqual(found.filter((k) => !k.sure).map((k) => k.value), ["postgres"]);
});

test("values of the repo's secret files are taken out wherever they stand, and nothing else is", () => {
  const { at } = repo();
  const hide = hider([at], {});
  assert.equal(hide("login with kite7Lantern! failed"), "login with (hidden) failed");
  assert.equal(hide(`data: ${Buffer.from("q8Zr1mPlx0Tn4Vb6").toString("base64")}`), "data: (hidden)==");
  assert.equal(hide("POSTGRES_PASSWORD=postgres\nimage: postgres:16"), "POSTGRES_PASSWORD=(hidden)\nimage: postgres:16");
  const code = 'const token = next(id);\nif (password === "") return;\nPORT=5432 /etc/shop/key production put-your-own-token-here-1';
  assert.equal(hide(code), code);
  assert.deepEqual(hiddenIn({ file: { content: "a q8Zr1mPlx0Tn4Vb6", lines: 1 }, list: ["kite7Lantern!"] }, hide), { file: { content: "a (hidden)", lines: 1 }, list: ["(hidden)"] });
});

test("commands that write out settings are held more strictly", () => {
  const hide = hider([], { SHOP_API_KEY: "zz9PlmQw31rtYu" });
  assert.equal(hide("SHOP_API_KEY=zz9PlmQw31rtYu"), "SHOP_API_KEY=(hidden)");
  assert.equal(hide("MAIL_PASSWORD=whatever", "printenv | sort"), "MAIL_PASSWORD=(hidden)");
  assert.equal(hide("MAIL_PASSWORD=whatever", "cat README.md"), "MAIL_PASSWORD=whatever");
});

test("a command that fails shows no password either, and ends as it did", () => {
  const { at, dir } = repo();
  const run = (line: string) => spawnSync(hideScript(join(dir, "app")), [line], { cwd: at, encoding: "utf8", env: { PATH: process.env.PATH, SHELL: "/bin/zsh", Z7_HIDE_IN: JSON.stringify([at]) } });
  const r = run("echo before; cat api/.env; echo 'no kite7Lantern!' >&2; exit 3");
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^before\n/);
  assert.match(r.stdout, /PORT=5432/);
  assert.equal(/kite7|q8Zr|harbor/.test(r.stdout + r.stderr), false);
  assert.equal(r.stderr, "no (hidden)\n");
  assert.equal(run("printf 'no end'").stdout, "no end");
  assert.equal(run("kill -9 $$").status, 137);
  assert.equal(run("echo ${Z7_HIDE_IN-gone}").stdout, "gone\n");
});

test("asking a safe place for a password is refused, listing names is not", () => {
  for (const c of ["security find-generic-password -s shop -w", "security dump-keychain", "kubectl get secret shop -o yaml", "kubectl -n live get secrets -o jsonpath={.data}", "kubectl get -o json secret/shop", "aws secretsmanager get-secret-value --secret-id shop", "aws ssm get-parameter --name x --with-decryption", "gh auth token"]) assert.equal(guardCommand(c), SHOWS_SECRET_MESSAGE, c);
  for (const c of ["kubectl get secrets", "kubectl get pods -o yaml", "kubectl get secret -o name", "aws secretsmanager list-secrets", "aws ssm get-parameter --name x", "gh auth status", "security find-certificate -a"]) assert.equal(guardCommand(c), null, c);
  assert.equal(guardCommand("cat .env && gh auth token", [], true), null);
  assert.notEqual(guardCommand("cat .env"), null);
});
