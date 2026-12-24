import { test } from "node:test";
import assert from "node:assert/strict";
import { readAddress } from "./address.ts";
import { likeOf } from "./variables.ts";

const a = (text: string) => {
  const r = readAddress(text);
  return r && [r.kind, r.host, r.port, r.user, r.password, r.database];
};

test("an address in one variable, in the ways apps write it", () => {
  assert.deepEqual(a("postgres://me:p%40ss@db.example.com:5433/shop?sslmode=require"), ["postgres", "db.example.com", 5433, "me", "p@ss", "shop"]);
  assert.deepEqual(a("postgresql+asyncpg://me:a/b?c@d#e%@db/shop"), ["postgres", "db", null, "me", "a/b?c@d#e%", "shop"]);
  assert.deepEqual(a("postgres://db"), ["postgres", "db", null, null, null, null]);
  assert.deepEqual(a("postgresql://me:x@one:5432,two:5432/shop"), ["postgres", "one", 5432, "me", "x", "shop"]);
  assert.deepEqual(a("mysql://root@[::1]:3307/shop"), ["mysql", "::1", 3307, "root", null, "shop"]);
  assert.deepEqual(a("jdbc:mysql://db:3306/shop?user=me&password=x%26y"), ["mysql", "db", 3306, "me", "x&y", "shop"]);
  assert.deepEqual(a("jdbc:sqlserver://db:1433;databaseName=shop;user=sa;password={a;b}"), ["sqlserver", "db", 1433, "sa", "a;b", "shop"]);
  assert.deepEqual(a("me:p:w@tcp(db:3306)/shop?parseTime=true"), ["mysql", "db", 3306, "me", "p:w", "shop"]);
  assert.deepEqual(a("Server=tcp:db.example.com,1433;Database=shop;User Id=sa;Password=x=y"), [null, "db.example.com", 1433, "sa", "x=y", "shop"]);
  assert.deepEqual(a("host=db port=5432 user=me password='a b' dbname=shop"), [null, "db", 5432, "me", "a b", "shop"]);
  for (const other of ["redis://db:6379", "https://example.com", "secret", "p=ss;word", ""]) assert.equal(readAddress(other), null, other);
});

test("what a variable is, by its name", () => {
  const expected: Record<string, string | null> = {
    DB_HOST: "host", PGHOST: "host", POSTGRES_PORT: "port", "db.port": "port", REWARDS_DB_NAME: "database", POSTGRES_DB: "database", PGDATABASE: "database", MYSQL_DATABASE: "database",
    DATABASE_URL: "url", REWARDS_DB_URL_RO: "url", SPRING_DATASOURCE_URL: "url", DB_USERNAME: "user", PGUSER: "user", DB_USER_PASSWORD: "password", MSSQL_SA_PASSWORD: "password", DB_HOST_READER: "host", DATABASE_CONNECTION_STRING: "url",
    REDIS_URL: null, MONGODB_HOST: null, API_URL: null, PASSWORD_SALT: null, POSTGRES_PASSWORD_FILE: null, DB_POOL_SIZE: null, PORT: null,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((n) => [n, likeOf(n)])), expected);
});
