# Flow: to walk from the source to the result and find the first place that is wrong

Draw the way in one line, with file and line for each hop:

`orders table → loadOrders (src/a.ts:12) → topic orders-v2 → consumer (src/b.py:40) → totals table → GET /totals → page`

Then take ONE real example (one id, one day, one request) and follow it from the source up. At every hop write what should be there and what is there. The first hop where they differ holds the cause or is next to it. Everything above it is only carrying the mistake on.

- A long way? Look at the middle first; that halves it. Good there: go up. Wrong there: go down.
- Is the source itself wrong? Then it is not the source yet: ask who wrote it, and go on from there.
- Ask the thing itself, not the code that reads it: the row, the message, the raw answer, the file. What the code should do is no proof of what it did.
- Compare with one that works: another id, yesterday, another environment. List every difference, also the small ones.

What to check at a hop:

| Hop | Look at |
|---|---|
| Any | how many went in and how many came out, and where the rest went; the same id on both sides; the type and unit of each field |
| Database | right server, database and schema; the query with its real values; joins that multiply or drop rows; NULL; time zone; an open transaction; an old replica; duplicate keys |
| API | the real request and raw answer: address, status, headers, body; which version runs there; paging that stops early; a retry that sends twice; an error that comes with status 200 |
| Stream, queue | is it sent at all; key and partition; how far the reader is behind; dead-letter queue; the message shape on both sides; order; the same message twice; from where a new reader starts |
| File, bucket | is it the newest; complete or half written; encoding, separator, header; prefix and date in its name |
| Job | did it run, when, with which version and settings; "succeeded" with 0 rows; two runs at once; the window of time it covers, on both sides the same; late data |
| Cache | clear or go around it: is it right then? What is in its key, how long it lives, who empties it |
| Page | what the network tab got against what is shown; state that is old; formatting and rounding |
| Settings | the value the running program really has, not the one in the file |

Only look. Reads have a limit and a filter (`limit 20`, one id, one day). No writes, no replays, no restarts, no empty queues. If a hop can't be reached from here, write the exact query or command for the user, and what each result would mean.
