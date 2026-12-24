// A small shop in SQLite and in Postgres, and the connections to them, for the page "Databases".
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DbFields } from "../shared/database.ts";
import { dbFile } from "../backend/src/lib/oldName.ts";
import { readConfig } from "../backend/src/config.ts";
import { Connections } from "../backend/src/database/connections.ts";
import { postgres } from "../backend/src/database/kinds/postgres.ts";
import { Kube } from "../backend/src/database/kube/kube.ts";
import { split } from "../backend/src/database/split.ts";
import { openDb } from "../backend/src/db.ts";
import { Changes } from "../backend/src/lib/changes.ts";
import { Keychain } from "../backend/src/lib/keychain.ts";

const [folder, port] = process.argv.slice(2) as [string, string | undefined];
const config = readConfig();
if (!config.dataDir.endsWith("/.z7-code-dev/try/data") || !config.keychainPath) throw new Error("Start this with `pnpm try`.");

const FIRST = ["Ada", "Grace", "Linus", "Margaret", "Edsger", "Barbara", "Ken", "Radia", "Zoë", "Jürgen", "Ngọc", "O'Brien"];
const LAST = ["Lovelace", "Hopper", "Hamilton", "Liskov", "Perlman", "Dijkstra", "Müller", "Nguyễn", "Smith", "O'Neil"];
const THINGS = ["Lamp", "Chair", "Desk", "Mug", "Notebook", "Backpack", "Keyboard", "Headphones", "Plant pot", "Blanket"];
const COLOURS = ["black", "white", "oak", "blue", "red", "green"];
const LONG = "The parcel came two days late, but the seller answered at once and was kind about it. ".repeat(60);
const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 3_600_000).toISOString();
const text = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`);
const pick = <T,>(list: readonly T[], n: number) => list[n % list.length]!;
const count = <T,>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i + 1));

const customers = count(5_200, (i) => [i, `${pick(FIRST, i)} ${pick(LAST, i * 7)}`, `customer${i}@example.test`, i % 9 === 0 ? null : pick(["Berlin", "Kraków", "São Paulo", "New York", "東京"], i), day(i)]);
const products = count(320, (i) => [i, `${pick(THINGS, i)}, ${pick(COLOURS, i * 3)}`, `${5 + (i % 90)}.${String(i % 100).padStart(2, "0")}`, i % 7 === 0 ? 0 : (i * 13) % 200, i % 5 === 0 ? null : `{"colour": "${pick(COLOURS, i * 3)}", "weight": ${i / 10}}`]);
const orders = count(8_000, (i) => [i, 1 + ((i * 31) % 5_200), pick(["new", "paid", "sent", "returned"], i), day(i + 300), i % 11 === 0 ? "Please leave it with the neighbour." : null]);
const items = count(8_000, (i) => [i, 1, 1 + ((i * 17) % 320), 1 + (i % 4)]).concat(count(8_000, (i) => [i, 2, 1 + ((i * 29) % 320), 1 + (i % 2)]));
const reviews = count(900, (i) => [i, 1 + (i % 320), 1 + ((i * 5) % 5_200), 1 + (i % 5), i % 10 === 0 ? LONG : i % 4 === 0 ? null : "Good, would buy again."]);

function lines(table: string, rows: (string | number | null)[][]): string[] {
  return Array.from({ length: Math.ceil(rows.length / 400) }, (_, i) => `INSERT INTO ${table} VALUES ${rows.slice(i * 400, i * 400 + 400).map((r) => `(${r.map(text).join(", ")})`).join(", ")}`);
}

function makeSqlite(file: string): void {
  const db = new DatabaseSync(`${file}.new`);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, city TEXT, created_at TEXT NOT NULL);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price NUMERIC(10, 2) NOT NULL CHECK (price >= 0), in_stock INTEGER NOT NULL DEFAULT 0, details TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), status TEXT NOT NULL DEFAULT 'new', ordered_at TEXT NOT NULL, note TEXT);
    CREATE TABLE order_items (order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE, line INTEGER NOT NULL, product_id INTEGER NOT NULL REFERENCES products (id), amount INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (order_id, line)) WITHOUT ROWID;
    CREATE TABLE reviews (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products (id), customer_id INTEGER REFERENCES customers (id), stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), text TEXT);
    CREATE TABLE pictures (product_id INTEGER PRIMARY KEY REFERENCES products (id), type TEXT NOT NULL, bytes BLOB NOT NULL);
    CREATE TABLE visits (at TEXT, page TEXT, big INTEGER, exact REAL);
    CREATE TABLE "Strange names" ("the ""key""" INTEGER PRIMARY KEY, "größe & wert" TEXT, "select" TEXT);
    CREATE INDEX orders_customer ON orders (customer_id);
    CREATE INDEX orders_status_day ON orders (status, ordered_at);
    CREATE VIEW order_totals AS SELECT o.id, c.name AS customer, o.status, SUM(p.price * i.amount) AS total FROM orders o JOIN customers c ON c.id = o.customer_id JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id GROUP BY o.id;
    CREATE TRIGGER orders_take_stock AFTER INSERT ON order_items BEGIN UPDATE products SET in_stock = max(0, in_stock - new.amount) WHERE id = new.product_id; END;
    DROP TRIGGER orders_take_stock;
    BEGIN;
  `);
  for (const [table, rows] of Object.entries({ customers, products, orders, order_items: items, reviews })) for (const line of lines(table, rows)) db.exec(line);
  const picture = db.prepare("INSERT INTO pictures VALUES (?, ?, ?)");
  for (let i = 1; i <= 40; i += 1) picture.run(i, "image/png", Buffer.alloc(200 + i * 37, i));
  const visit = db.prepare("INSERT INTO visits VALUES (?, ?, ?, ?)");
  for (let i = 1; i <= 6_000; i += 1) visit.run(day(i), i % 3 === 0 ? "/" : `/products/${i % 320}`, 9_007_199_254_740_993n + BigInt(i), i / 7);
  db.exec(`
    INSERT INTO "Strange names" VALUES (1, 'ä''b"c', 'x'), (2, NULL, '=1+1'), (3, '<b>not bold</b>', '');
    COMMIT;
    CREATE TRIGGER orders_take_stock AFTER INSERT ON order_items BEGIN UPDATE products SET in_stock = max(0, in_stock - new.amount) WHERE id = new.product_id; END;
    ANALYZE;
  `);
  db.close();
}

async function makePostgres(at: { host: string; port: number; password: string }): Promise<void> {
  const base = { ...at, user: "postgres", file: null, encrypt: "no" as const, serverName: "", onlyRead: false };
  const first = await postgres.connect({ ...base, database: "postgres" });
  const [there] = await first.run("SELECT 1 FROM pg_database WHERE datname = 'shop'");
  if (there!.rows.length > 0) return first.close();
  await first.run("CREATE DATABASE shop");
  await first.close();
  const s = await postgres.connect({ ...base, database: "shop" });
  const run = async (sql: string) => {
    for (const one of split(sql, s.reads)) await s.run(one.sql);
  };
  await run(`
    CREATE TYPE order_status AS ENUM ('new', 'paid', 'sent', 'returned');
    CREATE SCHEMA stock;
    CREATE TABLE customers (id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, city text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name text NOT NULL, price numeric(10, 2) NOT NULL CHECK (price >= 0), in_stock integer NOT NULL DEFAULT 0, details jsonb);
    CREATE TABLE orders (id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, customer_id bigint NOT NULL REFERENCES customers, status order_status NOT NULL DEFAULT 'new', ordered_at timestamptz NOT NULL DEFAULT now(), note text);
    CREATE TABLE order_items (order_id bigint NOT NULL REFERENCES orders ON DELETE CASCADE, line integer NOT NULL, product_id integer NOT NULL REFERENCES products, amount integer NOT NULL DEFAULT 1, PRIMARY KEY (order_id, line));
    CREATE TABLE reviews (id integer PRIMARY KEY, product_id integer NOT NULL REFERENCES products, customer_id bigint REFERENCES customers, stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5), text text);
    CREATE TABLE stock.moves (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id integer NOT NULL REFERENCES products, by_how_many integer NOT NULL, tags text[], took interval, exact numeric, picture bytea, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE visits (at timestamptz, page text);
    COMMENT ON COLUMN orders.note IS 'What the customer wrote for the courier';
  `);
  for (const [table, rows] of Object.entries({ customers, products, orders, order_items: items, reviews })) for (const line of lines(table, rows)) await s.run(line);
  await run(`
    INSERT INTO stock.moves (product_id, by_how_many, tags, took, exact, picture, at) SELECT 1 + n % 320, n % 40 - 20, CASE WHEN n % 3 = 0 THEN ARRAY['return', 'a "quoted" one'] END, n * interval '1 minute', n * 1234567890.12345678901234567890, decode(repeat('ab', n % 300), 'hex'), timestamptz '2025-01-01' + n * interval '1 hour' FROM generate_series(1, 6000) n;
    INSERT INTO visits SELECT timestamptz '2025-01-01' + n * interval '1 minute', '/products/' || n % 320 FROM generate_series(1, 30000) n;
    SELECT setval(pg_get_serial_sequence('customers', 'id'), 5200), setval(pg_get_serial_sequence('products', 'id'), 320), setval(pg_get_serial_sequence('orders', 'id'), 8000);
    CREATE INDEX orders_customer ON orders (customer_id);
    CREATE INDEX orders_open ON orders (ordered_at) WHERE status = 'new';
    CREATE VIEW order_totals AS SELECT o.id, c.name AS customer, o.status, sum(p.price * i.amount) AS total FROM orders o JOIN customers c ON c.id = o.customer_id JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id GROUP BY o.id, c.name;
    CREATE MATERIALIZED VIEW best_sellers AS SELECT p.name, sum(i.amount) AS sold FROM products p JOIN order_items i ON i.product_id = p.id GROUP BY p.name ORDER BY sold DESC;
    CREATE FUNCTION price_with_tax(price numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT round(price * 1.19, 2) $$;
    CREATE FUNCTION take_stock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE products SET in_stock = greatest(0, in_stock - new.amount) WHERE id = new.product_id; RETURN new; END $$;
    CREATE TRIGGER take_stock AFTER INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION take_stock();
    CREATE PROCEDURE cancel_order(which bigint) LANGUAGE sql AS $$ DELETE FROM orders WHERE id = which $$;
    CREATE ROLE readers NOLOGIN;
    CREATE ROLE reports LOGIN PASSWORD 'made-up' IN ROLE readers;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO readers;
    GRANT USAGE ON SCHEMA stock TO readers;
    ANALYZE;
  `);
  await s.close();
}

const file = join(folder, "home/shop.db");
if (!existsSync(file)) {
  for (const end of ["", "-journal"]) rmSync(`${file}.new${end}`, { force: true });
  makeSqlite(file);
  // Whole before it has its name.
  const { renameSync } = await import("node:fs");
  renameSync(`${file}.new`, file);
}
if (port) await makePostgres({ host: "127.0.0.1", port: Number(port), password: "shop-secret" });

const db = openDb(dbFile(config.dataDir));
const connections = new Connections(db, new Keychain(config.keychainPath), new Changes(), new Kube({ program: config.kubectlPath }));
const known = new Set(connections.list().map((c) => c.fields.name));
const typed = (value: string) => ({ from: "typed" as const, value });
const base: DbFields = { name: "", kind: "sqlite", stage: "local", may: "ask", way: { by: "direct" }, file: null, host: null, port: null, user: null, password: null, database: null, encrypt: "no" };
const wanted: DbFields[] = [{ ...base, name: "Shop (SQLite)", file }];
if (port) {
  const pg: DbFields = { ...base, kind: "postgres", host: typed("127.0.0.1"), port: typed(port), user: typed("postgres"), password: typed("shop-secret"), database: typed("shop") };
  wanted.push({ ...pg, name: "Shop", stage: "dev" }, { ...pg, name: "Shop live", stage: "prod", may: "read" });
}
for (const fields of wanted) if (!known.has(fields.name)) await connections.save(null, fields);
await connections.close();
db.close();
