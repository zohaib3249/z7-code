import assert from "node:assert/strict";
import { test } from "node:test";
import { readEnv } from "./envFile.ts";
import { databasesIn } from "./said.ts";

const value = (text: string, name = "A") => readEnv(text).get(name)?.text;
const said = (text: string) => databasesIn(readEnv(text));
/** kind, user, password, host, port, database */
const short = (text: string) => said(text).map((s) => [s.kind, s.user, s.password, s.host, s.port, s.database]);

test("lines as tools write them", () => {
  assert.equal(value("A=b"), "b");
  assert.equal(value("\uFEFFexport A = 'b # c' # why"), "b # c");
  assert.equal(value("A=pa#ss # why"), "pa#ss");
  assert.equal(value('A="one\\ntwo \\"x\\" \\\\ \\$B"\nB=no'), 'one\ntwo "x" \\ $B');
  assert.equal(value('A="one\r\ntwo"\r\nB=1'), "one\ntwo");
  assert.equal(value("A: b"), "b");
  assert.equal(value("A=1\nA=2"), "2");
  assert.equal(value("A=\"never ends\nB=1"), "\"never ends");
  assert.equal(readEnv("A=\"never ends\nB=1").get("B")?.text, "1");
  assert.equal(value("A=$(touch /tmp/x)`id`"), "$(touch /tmp/x)`id`");
});

test("references: only to this file, and without end is no end", () => {
  assert.equal(value("B=x\nA=${B}-$B-${C:-y}"), "x-x-y");
  assert.equal(value("B=x\nA='${B}'"), "${B}");
  assert.equal(value("A=pa$$word$1"), "pa$$word$1");
  assert.deepEqual(readEnv("A=1${GONE}2").get("A"), { text: "12", part: true });
  assert.equal(readEnv("A=${B}\nB=${A}").get("A")?.part, true);
  const start = Date.now();
  const bomb = `A0=${"x".repeat(100)}\n${Array.from({ length: 40 }, (_, i) => `A${i + 1}=${`\${A${i}}`.repeat(10)}`).join("\n")}`;
  assert.ok(readEnv(bomb).get("A40")!.text.length <= 20_000);
  assert.ok(Date.now() - start < 3_000);
});

test("addresses, under any name", () => {
  for (const scheme of ["postgres", "postgresql", "postgresql+psycopg", "postgresql+asyncpg", "psql", "postgis"]) assert.deepEqual(short(`ANY_NAME=${scheme}://me:word@localhost:5433/shop?schema=public`), [["postgres", "me", "word", "localhost", 5433, "shop"]], scheme);
  for (const scheme of ["mysql", "mysql2", "mariadb", "mysql+pymysql"]) assert.deepEqual(short(`X=${scheme}://me:word@h.test/shop`), [["mysql", "me", "word", "h.test", null, "shop"]], scheme);
  assert.deepEqual(short("X=mssql+pyodbc://sa:word@h.test:1433/shop?driver=ODBC+Driver+18"), [["sqlserver", "sa", "word", "h.test", 1433, "shop"]]);
  assert.deepEqual(short("X=jdbc:sqlserver://h.test:1433;databaseName=shop;user=sa;password=word"), [["sqlserver", "sa", "word", "h.test", 1433, "shop"]]);
  assert.deepEqual(short("X=Server=tcp:h.test,1433;Initial Catalog=shop;User Id=sa;Password=word"), [["sqlserver", "sa", "word", "h.test", 1433, "shop"]]);
  assert.deepEqual(short("X=jdbc:postgresql://h.test:5432/shop?user=me&password=p%40ss@word"), [["postgres", "me", "p@ss@word", "h.test", 5432, "shop"]]);
  assert.deepEqual(short("U=me\nP=word\nX=postgres://${U}:${P}@h.test/shop"), [["postgres", "me", "word", "h.test", null, "shop"]]);
  assert.deepEqual(said("X=postgres://a:b@h.test/d?sslmode=require\nY=postgres://a:b@h.test/d?sslmode=verify-full\nZ=mysql://a:b@h.test/d?ssl=false").map((s) => s.encrypt), ["yes", "checked", "no"]);
  assert.deepEqual(said("X=sqlite:///./shop.db\nY=file:./dev.db\nZ=sqlite://:memory:\nW=jdbc:sqlite:x.db").map((s) => s.file), ["///./shop.db", "./dev.db", "x.db"]);
});

test("strange passwords come out whole, and never as something else", () => {
  assert.deepEqual(short("X=postgres://me:p%40:/?#[]w@h.test:5432/shop"), [["postgres", "me", "p@:/?#[]w", "h.test", 5432, "shop"]]);
  assert.deepEqual(short("X=postgres://me:a?b=c@h.test/shop"), [["postgres", "me", "a?b=c", "h.test", null, "shop"]]);
  assert.deepEqual(short("X=postgres://me:50%@h.test/shop"), [["postgres", "me", "50%", "h.test", null, "shop"]]);
  // Broken ones: nothing is better than a password in the place of the host.
  for (const broken of ["postgres://me:Hidden-1", "postgres://me:Hid den@", "postgres://<user>:<Hidden>@<host>/db", "mysql://h.test:Hidden/x", "postgres://"]) {
    assert.doesNotMatch(JSON.stringify(said(`X=${broken}`).map((s) => ({ ...s, password: null }))), /Hid/, broken);
  }
  assert.deepEqual(short('DB_HOST=h.test\nDB_USER=me\nDB_NAME=shop\nDB_PASSWORD="a\'b \\"c\\" $5 #1"').map((s) => s[2]), ['a\'b "c" $5 #1']);
  assert.equal(said("DB_HOST=h\nDB_USER=me\nDB_PASSWORD=encrypted:abc")[0]!.password, null);
  assert.equal(said("DB_HOST=h\nDB_USER=me\nDB_PASSWORD=ab${GONE}")[0]!.password, null);
});

test("parts that begin the same belong together", () => {
  assert.deepEqual(short("DB_HOST=h.test\nDB_PORT=5433\nDB_NAME=shop\nDB_USER=me\nDB_PASSWORD=word\nREDIS_HOST=r\nSMTP_HOST=m\nSMTP_PASSWORD=x"), [["postgres", "me", "word", "h.test", 5433, "shop"]]);
  assert.deepEqual(short("PGHOST=h.test\nPGUSER=me\nPGDATABASE=shop\nPGPASSWORD=word"), [["postgres", "me", "word", "h.test", null, "shop"]]);
  assert.deepEqual(short("POSTGRES_USER=me\nPOSTGRES_PASSWORD=word\nPOSTGRES_DB=shop"), [["postgres", "me", "word", null, null, "shop"]]);
  assert.deepEqual(short("MYSQL_HOST=h.test\nMYSQL_DATABASE=shop\nMYSQL_ROOT_PASSWORD=word"), [["mysql", "root", "word", "h.test", null, "shop"]]);
  assert.deepEqual(short("MSSQL_SA_PASSWORD=word"), [["sqlserver", "sa", "word", null, null, null]]);
  assert.deepEqual(short("SQL_SERVER=h.test\nSQL_PORT=1433\nSQL_DATABASE=shop\nSQL_USER=me\nSQL_PASSWORD=word"), [["sqlserver", "me", "word", "h.test", 1433, "shop"]]);
  assert.deepEqual(short("DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nDB_DATABASE=shop\nDB_USERNAME=me\nDB_PASSWORD=word"), [["mysql", "me", "word", "127.0.0.1", null, "shop"]]);
  assert.deepEqual(short("DB_ENGINE=django.db.backends.postgresql\nDB_HOST=h.test:5440\nDB_NAME=shop\nDB_USER=me"), [["postgres", "me", null, "h.test", 5440, "shop"]]);
  assert.deepEqual(said("DB_ENGINE=django.db.backends.sqlite3\nDB_NAME=db.sqlite3").map((s) => s.file), ["db.sqlite3"]);
  assert.deepEqual(short("ORDERS_DB_HOST=a.test\nORDERS_DB_NAME=orders\nORDERS_DB_USER=o\nUSERS_DB_HOST=b.test\nUSERS_DB_NAME=users\nUSERS_DB_USER=u").map((s) => [s[1], s[3], s[5]]), [["o", "a.test", "orders"], ["u", "b.test", "users"]]);
  assert.deepEqual(short("DB_HOST=a.test\nDB_HOST_READ=b.test\nDB_USER=me\nDB_NAME=shop").map((s) => [s[1], s[3], s[5]]), [["me", "a.test", "shop"], ["me", "b.test", "shop"]]);
  assert.equal(said("DB_HOST=h.test\nDB_USER=me\nDB_NAME=shop")[0]!.sure, false);
  for (const other of ["DB_TYPE=mongodb\nDB_HOST=h", "MONGO_URL=mongodb://a:b@h/d", "REDIS_URL=redis://:x@h", "DB_PORT=tcp://172.17.0.2:5432", "API_URL=https://a.test", "username=me", "IMPORT=1", ""]) assert.deepEqual(said(other), [], other);
});

test("what is no list of settings gives nothing, quickly", () => {
  const start = Date.now();
  assert.deepEqual(said("\0\0\u0001binary"), []);
  assert.deepEqual(said("}{][=\n===\n\"\n'\n${${${"), []);
  assert.deepEqual(said(`X=${"A_".repeat(120_000)}`), []);
  assert.deepEqual(said(`${"A_".repeat(120_000)}=1`), []);
  said(`${"\"\n".repeat(100_000)}`);
  said(Array.from({ length: 20_000 }, (_, i) => `DB${i}_HOST="h${i}`).join("\n"));
  assert.ok(Date.now() - start < 5_000);
});
