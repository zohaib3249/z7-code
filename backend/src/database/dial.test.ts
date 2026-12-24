// When encryption is tried, and when it is done without.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dial, isRemote } from "./dial.ts";
import { type Address, DbError, type Driver, type Session } from "./driver.ts";
import { failureOf } from "./plain.ts";
import { NO_POSTGRES, newApp, pgForm, throwawayPostgres } from "./test/world.ts";

const at: Address = { host: "db.shop.test", port: 1, user: null, password: null, database: null, file: null, encrypt: "yes", serverName: "", onlyRead: false };
/** A database that answers what is given for each kind of try. */
function made(answers: Partial<Record<Address["encrypt"], Error>>) {
  const tried: string[] = [];
  const driver = { kind: "postgres", connect: async (a: Address) => (tried.push(a.encrypt), answers[a.encrypt] ? Promise.reject(answers[a.encrypt]) : ({} as Session)) } as unknown as Driver;
  return { driver, tried };
}
const NONE = new Error("The server does not support SSL connections");
const NEEDS = new DbError('no pg_hba.conf entry for host "10.0.0.1", user "a", database "b", no encryption', { code: "28000" });
const WRONG = new DbError("password authentication failed", { code: "28P01" });

test("automatic: encrypted first, once without when that is the reason, never for another", async () => {
  const cases: [Partial<Record<"yes" | "no", Error>>, string, RegExp | null][] = [
    [{}, "yes", null],
    [{ yes: NONE }, "yes,no", null],
    [{ yes: new Error("Server did not negotiate encryption, but the 'encrypt' config option is set to `true`.") }, "yes,no", null],
    [{ yes: Object.assign(new Error("Server does not support secure connection"), { code: "HANDSHAKE_NO_SSL_SUPPORT" }) }, "yes,no", null],
    [{ yes: Object.assign(new Error("write EPROTO unsupported protocol"), { code: "EPROTO" }) }, "yes,no", null],
    [{ yes: new DbError('no pg_hba.conf entry for host "1.2.3.4", user "a", database "b", SSL encryption', { code: "28000" }) }, "yes,no", null],
    [{ yes: WRONG }, "yes", /password authentication/],
    [{ yes: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }, "yes", /ECONNREFUSED/],
    [{ yes: NONE, no: WRONG }, "yes,no", /password authentication/],
    [{ yes: NONE, no: NEEDS }, "yes,no", /does not support SSL/],
  ];
  for (const [answers, tried, wrong] of cases) {
    const m = made(answers);
    if (wrong === null) assert.equal((await dial(m.driver, at, "auto")).address.encrypt, tried.split(",").at(-1));
    else await assert.rejects(dial(m.driver, at, "auto"), wrong);
    assert.equal(m.tried.join(), tried);
  }
  for (const strict of ["yes", "checked", "no"] as const) {
    const m = made({ yes: NONE, checked: NONE, no: NEEDS });
    await assert.rejects(dial(m.driver, at, strict));
    assert.deepEqual(m.tried, [strict]);
  }
  assert.deepEqual(["localhost", "127.0.0.1", "::1", "/tmp/s", "db.shop.test", "10.0.0.3"].map((host) => isRemote({ host })), [false, false, false, false, true, true]);
});

test("the texts lead to the setting that helps", () => {
  assert.match(failureOf("postgres", "PostgreSQL", NEEDS).message, /only takes encrypted connections.*Choose Automatic/s);
  assert.match(failureOf("postgres", "PostgreSQL", NONE).message, /can't encrypt.*Choose Automatic/s);
});

test("a real one: a port in the host, and each setting against a database with and without encryption", { skip: NO_POSTGRES }, async () => {
  const [none, only] = await Promise.all([throwawayPostgres(), throwawayPostgres("only")]);
  const app = newApp();
  const says = async (port: number, encrypt: "auto" | "no" | "yes" | "checked") => (await app.dbs.connections.try(null, pgForm(5432, "ask", { encrypt, host: { from: "typed", value: `127.0.0.1:${port}` } }))).message;
  try {
    assert.match(await says(none.port, "auto"), /^Connected to PostgreSQL [\d.]+\.$/);
    assert.match(await says(none.port, "no"), /^Connected/);
    assert.match(await says(none.port, "yes"), /can't encrypt/);
    assert.match(await says(only.port, "auto"), /^Connected/);
    assert.match(await says(only.port, "no"), /only takes encrypted/);
    assert.match(await says(only.port, "checked"), /certificate/);
  } finally {
    await app.close();
    await Promise.all([none.stop(), only.stop()]);
  }
});
