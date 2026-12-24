import assert from "node:assert/strict";
import { test } from "node:test";
import { format } from "./format.ts";
import { tokens } from "./sql.ts";

test("a query gets a line for each part, and lists that are long one for each entry", () => {
  assert.equal(
    format("select c.name, count(*) as orders, sum(i.price*i.count) as spent, max(o.ordered_at) as newest from customers c left join orders o on o.customer_id=c.id where c.country in ('VN', 'DE') and o.ordered_at between '2025-01-01' and '2025-02-01' or c.id = 3 group by c.name order by spent desc limit 20;", "postgres"),
    `SELECT
  c.name,
  count(*) AS orders,
  sum(i.price*i.count) AS spent,
  max(o.ordered_at) AS newest
FROM customers c
LEFT JOIN orders o ON o.customer_id=c.id
WHERE
  c.country IN ('VN', 'DE')
  AND o.ordered_at BETWEEN '2025-01-01' AND '2025-02-01'
  OR c.id = 3
GROUP BY c.name
ORDER BY spent DESC
LIMIT 20;`,
  );
  assert.equal(format("select a from b where c in (select d from e where f=1)", "sqlite"), "SELECT a\nFROM b\nWHERE c IN (\n  SELECT d\n  FROM e\n  WHERE f=1\n)");
  assert.equal(format("update a set b=1,c=2 where d=3", "mysql"), "UPDATE a\nSET b=1, c=2\nWHERE d=3");
});
test("names, texts and comments stay letter by letter, whatever comes", () => {
  const pieces = ["select", "from", "where", "a.from", '"Group By"', "'it''s; select'", "-- a, b\n", "/* from */", "(", ")", ",", "=", "::int", "b", "and", "between", "extract(year from d)", "is distinct from", "left(a, 2)", "for update", "union all", "case when a then b end", ";", "$1", "1.5", "join c on", "order by", "*", "over (partition by a order by b)", "\n\n", "with x as (select 1)", "[a b]", "`x`"];
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const kind of ["postgres", "mysql", "sqlite", "sqlserver"] as const) {
    for (let i = 0; i < 1500; i++) {
      const text = `${["select ", "with a as (", "insert into t ", "update t set ", "drop table "][random(5)]}${Array.from({ length: 2 + random(14) }, () => pieces[random(pieces.length)]).join(random(4) === 0 ? "" : " ")}`;
      const words = (s: string) => tokens(s, kind).map((t) => (t.type === "word" ? t.value : t.text.trimEnd()));
      const once = format(text, kind);
      assert.deepEqual(words(once), words(text), text);
    }
  }
});
test("what it doesn't know, it leaves alone", () => {
  for (const t of ["create  function f() returns int as $$ select  1 $$ language sql", "grant  select on a to b", "", "  -- only words"]) assert.equal(format(t, "postgres"), t);
});
test("format: each statement begins on its own line", () => {
  assert.equal(format("select 1; select 2", "postgres"), "SELECT 1;\n\nSELECT 2");
  assert.equal(format("SELECT 1;\n-- two\nSELECT 2;", "postgres"), "SELECT 1;\n-- two\nSELECT 2;");
});
