# Sources: before the first guess, to find everywhere the wrong thing could come from

Make this list first. A cause that is not on it will not be found.

| Kind | Where it shows in a repo |
|---|---|
| Database | connection strings and their names in settings, ORM models, migrations, `.sql`, repositories, query builders |
| Another service | HTTP and gRPC clients, base addresses, SDKs, OpenAPI or proto files, webhooks that come in |
| Stream or queue | topic, stream, queue and subscription names, consumers, producers, dead-letter queues |
| File or bucket | readers and writers, paths and prefixes, uploads, CSV, Parquet, JSON |
| Scheduled work | cron lines, workflow files, DAGs, notebooks, "run every" in code or infrastructure |
| Cache | Redis, in-memory maps, CDN and browser caches, materialized views, build output |
| Settings | defaults in code, settings files, variables of the environment, feature switches, per-customer overrides |
| A person | forms, admin pages, manual imports, a script somebody runs by hand |

How to find them in a repo you don't know:
1. The pages of the repo and its README, then the dependency file: each driver, client or SDK in it is a source.
2. The settings: every name that ends in url, host, table, topic, bucket, queue or key. Take the names, never open a file with secrets. How a connection is chosen (which environment, which account) matters as much as its name.
3. Search from the result backwards: where is the wrong field written, who calls that, what do they read.
4. The other side of each shared thing: who else writes this table, stream or bucket? In another repo, look there.

For each source that can reach the wrong result, note one line:

`name | kind | who writes it | who reads it, file:line | which environment | how fresh it should be | can I look at it?`

One you can't look at stays on the list as "not seen", and stands in the answer. Is there a second writer of the same data? That is the first suspect.
