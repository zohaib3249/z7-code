import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.ts";
import { split } from "./split.ts";
import type { Reads } from "./words.ts";

const pg: Reads = { kind: "postgres" };
const my: Reads = { kind: "mysql" };
const lite: Reads = { kind: "sqlite" };
const ms: Reads = { kind: "sqlserver" };
const texts = (sql: string, reads: Reads) => split(sql, reads).map((s) => s.sql);
const does = (sql: string, reads: Reads) => split(sql, reads).map((s) => classify(s, reads.kind).does);
const warns = (sql: string, reads: Reads) => classify(split(sql, reads)[0]!, reads.kind).warning;

test("what works outside of the database is never taken for reading", () => {
  const leaves = (sql: string, reads: Reads) => split(sql, reads).map((s) => classify(s, reads.kind)).some((v) => v.outside);
  for (const sql of ["select * from openrowset('x', 'y', 'z')", "select * from OPENQUERY(other, 'delete from t')", "select a from opendatasource('x', 'y').d.s.t", "exec master..xp_cmdshell 'dir'", "exec [master].[dbo].[xp_cmdshell] 'dir'", "select * from sys.fn_xe_file_target_read_file('x', null, null, null)", "exec sp_OACreate 'x'"]) {
    assert.equal(leaves(sql, ms), true, sql);
    assert.notEqual(does(sql, ms)[0], "reads", sql);
  }
  for (const [sql, reads] of [["select readfile('x')", lite], ["select writefile('x', 1)", lite], ["select load_extension('x')", lite], ["select http_get('http://x')", pg], ["select aws_s3.query_export_to_s3('select 1', 'x')", pg]] as const) {
    assert.equal(leaves(sql, reads), true, sql);
    assert.equal(does(sql, reads)[0], "unknown", sql);
  }
  assert.deepEqual(does("select dblink, http from edit", pg), ["reads"]);
});

test("split: quotes, comments and dollars hold a semicolon", () => {
  assert.deepEqual(texts("select ';' ; -- a;b\n select 2 /* ; /* ; */ ; */ ;; ", pg), ["select ';'", "select 2"]);
  assert.deepEqual(texts("select $$a;b$$; select $x$ $$;$$ $x$, \"a;b\"", pg), ["select $$a;b$$", 'select $x$ $$;$$ $x$, "a;b"']);
  assert.deepEqual(texts("select E'\\';'; select '\\'; select 1", pg), ["select E'\\';'", "select '\\'", "select 1"]);
  assert.deepEqual(texts("select '\\';'; select 1 # ;\n; select `a;b`", my), ["select '\\';'", "select 1", "select `a;b`"]);
  assert.deepEqual(texts("select '\\'; select 1", { ...my, backslash: false }), ["select '\\'", "select 1"]);
  assert.deepEqual(texts("select [a;b]; select 'it''s;'", lite), ["select [a;b]", "select 'it''s;'"]);
  assert.deepEqual(texts("select 1; /* never ends ; select 2", pg), ["select 1"]);
  // `--` without a space is a minus twice in MySQL.
  assert.deepEqual(texts("select 5--1; select 2", my), ["select 5--1", "select 2"]);
  assert.deepEqual(texts("  \n;;", pg), []);
});

test("split: positions are those of the whole text", () => {
  const sql = "select 1;\n  -- ü\n  select nope";
  const [, second] = split(sql, pg);
  assert.equal(sql.slice(second!.at, second!.at + 11), "select nope");
});

test("split: bodies of functions, triggers and procedures stay whole", () => {
  assert.equal(texts("create function f() returns int begin atomic select case when true then 1 end; select 2; end; select 1", pg).length, 2);
  assert.equal(texts("create rule r as on insert to t do also (delete from a; delete from b); select 1", pg).length, 2);
  assert.equal(texts("create trigger x after insert on t begin update t set a = case when 1 then 2 end; delete from b; end; select 1", lite).length, 2);
  assert.equal(texts("create temp trigger x after insert on t begin select 1; end; select 1", lite).length, 2);
  assert.deepEqual(texts("delimiter $$\ncreate procedure p() begin select 1; end$$\ndelimiter ;\nselect 2; select 3", my), ["create procedure p() begin select 1; end", "select 2", "select 3"]);
  assert.deepEqual(texts("DELIMITER //\nselect ';' //\nselect 2//", my), ["select ';'", "select 2"]);
  const body = "create procedure p(n int) begin declare i int; if n > 1 then select if(n > 2, 1, 2); elseif n < 0 then select 3; end if; while i < 3 do set i = i + 1; end while; case n when 1 then select 1; else begin end; end case; end";
  assert.deepEqual(texts(`${body}; select 1`, my), [body, "select 1"]);
});

test("split: GO ends a batch of SQL Server only on a line of its own", () => {
  assert.deepEqual(texts("select 1\nGO\nselect 'a\nGO\nb'; select 2\n go 2 \nselect go from t", ms), ["select 1", "select 'a\nGO\nb'; select 2", "select 'a\nGO\nb'; select 2", "select go from t"]);
});

test("classify: what surely only reads", () => {
  for (const sql of ["select 1", "(select 1) union (select 2)", "with a as (select 1) select * from a", "values (1)", "table t", "show all", "explain delete from t", "explain (costs off) update t set a = 1", "set search_path = a, b", "declare c cursor for select 1", "fetch 5 from c", "select count(*), lower(a) from t where b in (1, 2)", "select 'delete from t'", 'select "delete" from t', "-- drop table t\nselect 1"]) assert.deepEqual(does(sql, pg), ["reads"], sql);
  for (const sql of ["show tables", "describe t", "desc t", "explain select 1", "use shop", "set @a = 1, @b := (select 2)", "set names utf8mb4", "select replace(a, 'x', 'y') from t"]) assert.deepEqual(does(sql, my), ["reads"], sql);
  for (const sql of ["pragma table_info(t)", "pragma user_version", "explain query plan delete from t", "select * from pragma_table_info('t')"]) assert.deepEqual(does(sql, lite), ["reads"], sql);
  for (const sql of ["select * from [update]", "declare @a int = 1; select @a", "with a as (select 1 x) select * from a", "set nocount on; select 1", "if 1 = 1 select 1 else select 2"]) assert.deepEqual(does(sql, ms), ["reads"], sql);
});

test("classify: nothing that changes something passes as reading", () => {
  for (const sql of [
    "insert into t values (1)", "with a as (delete from t returning *) select * from a", "with a as (select 1) update t set a = 1", "with x as (insert into t values (1) returning 1) select 1", "select * into new from t", "select 1 as a into temp b", "explain analyze delete from t", "explain (analyze, buffers) insert into t values (1)", "explain (verbose, analyze true) select f() into x",
    "do $$ begin delete from t; end $$", "call p()", "copy t from '/tmp/x'", "copy (select 1) to program 'sh'", "copy t to '/tmp/x'", "execute q", "prepare q as delete from t", "vacuum", "truncate t", "set transaction read write", "set session characteristics as transaction read write", "set default_transaction_read_only = off", "set role admin", "reset all", "discard all", "lock table t", "notify a", "select * from t for update", "select 1 for no key update",
    "commit prepared 'x'", "/* a */ /* b /* c */ */ drop table t", "create table a (b int)", "listen x", "load 'x'", "refresh materialized view m", "alter system set a = 1", "security label on table t is 'x'", "import foreign schema a from server b into c", "select U&\"\\0066\"()", "merge into t using s on true when matched then delete", "declare c cursor for delete from t", "reindex table t", "checkpoint", "comment on table t is 'x'",
  ]) assert.ok(does(sql, pg).every((d) => d !== "reads"), sql);
  for (const sql of ["replace into t values (1)", "select * from t into outfile '/tmp/x'", "select 1 into @a", "/*!50000 delete from t */", "select 1 /*! into outfile '/tmp/x' */", "set global a = 1", "set @a = 1, global b = 2", "set @@session.transaction_read_only = 0", "set session transaction read write", "set password = 'x'", "load data infile 'x' into table t", "handler t open", "kill 3", "do release_all_locks()", "lock tables t write", "flush tables", "analyze table t", "explain analyze delete from t", "select * from t lock in share mode", "xa start 'a'", "install plugin a soname 'b'", "rename table a to b"]) assert.ok(does(sql, my).every((d) => d !== "reads"), sql);
  for (const sql of ["pragma user_version = 3", "pragma journal_mode = delete", "pragma journal_mode(delete)", "pragma main.writable_schema = 1", "pragma optimize", "pragma wal_checkpoint", "attach 'x' as y", "detach y", "vacuum into 'x'", "with a as (select 1) delete from t", "insert or replace into t values (1)", "reindex", "analyze", "table t"]) assert.ok(does(sql, lite).every((d) => d !== "reads"), sql);
  for (const sql of ["select 1 delete from t", "select 1\ndrop table t", "sp_who", "exec sp_who", "select * into #a from t", "select * from openquery(a, 'delete')", "if 1 = 1 begin truncate table t end", "declare @s nvarchar(9) = 'x'; exec(@s)", "select next value for s", "with a as (select 1 x) update a set x = 2", "waitfor delay '1'", "dbcc checkdb", "select * from t with (updlock)", "grant select on t to a", "set identity_insert t on", "kill 5", "use a; [sp_rename] 'a', 'b'"]) assert.ok(does(sql, ms).every((d) => d !== "reads"), sql);
  // Another setting of quotes than ours: nothing after the first statement slips through as part of it.
  assert.deepEqual(does("select 1; delete from t", pg), ["reads", "rows"]);
});

test("classify: functions are named, so that the database can be asked about them", () => {
  const calls = (sql: string) => classify(split(sql, pg)[0]!, "postgres").calls;
  assert.deepEqual(calls("select count(*), my_job(1), pg_catalog.pg_terminate_backend(3), \"Odd one\" (4) from f(1) where a in (1) and exists (select 1)"), ["my_job", "pg_terminate_backend", "Odd one", "f"]);
  assert.deepEqual(calls("select mine.count(1)"), ["count"]);
});

test("classify: warnings in plain words", () => {
  assert.equal(warns("delete from orders", pg), "Removes every row of orders: there is no WHERE.");
  assert.equal(warns("update public.orders o set a = (select 1 where true)", pg), "Changes every row of public.orders: there is no WHERE.");
  assert.equal(warns("delete from orders where 1 = 1", pg), "Removes every row of orders: its WHERE is true for all.");
  assert.equal(warns("delete from orders where id = 1", pg), null);
  assert.equal(warns("with a as (delete from orders) select * from a where 1 = 2", pg), "Removes every row of orders: there is no WHERE.");
  assert.equal(warns("insert into t values (1) on conflict (id) do update set a = 1", pg), null);
  assert.match(warns('drop table if exists "My orders" cascade', pg)!, /^Removes the table My orders and everything in it, together with all that uses it\. It can't be brought back\.$/);
  assert.match(warns("truncate table a.b", pg)!, /Removes every row of a\.b/);
  assert.match(warns("alter table t drop column c", pg)!, /Removes the column c/);
  assert.equal(warns("alter table t drop constraint c", pg), null);
  assert.match(warns("select 1 delete from t", ms)!, /every row of t/);
  assert.match(warns("explain analyze delete from t", pg)!, /Really runs it.*every row of t/);
});

test("a long text is read quickly", () => {
  const sql = "insert into t values (1, 'a;b'); -- x\n".repeat(20_000);
  const at = performance.now();
  assert.equal(split(sql, pg).length, 20_000);
  assert.ok(performance.now() - at < 3_000);
});
