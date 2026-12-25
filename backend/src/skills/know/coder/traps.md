# Traps: when you touch data, money, time, several things at once, or what others call

Read only the part that fits.

**What others use** (an API, event, table, file format, exported function): add, don't change. New field optional; first the reader that takes both, then the writer. Renaming and removing are their own later step. An enum with a new value breaks readers that list them all.

**Database**: values go in as parameters, never into the text of the query. A migration must run while the old code still runs: add the column, fill it, use it, then drop the old one in a later change. Big tables: no lock for the whole table, fill in portions. What belongs together is in one transaction, without calls to other services inside it. A query in a loop is one query. A new filter or sort needs an index.

**Several at once, and again**: whatever is retried or comes from a queue will come twice; the second time must change nothing (a unique key, an upsert, a stored id). "Look, then write" loses a race: let the database decide. Always await; a promise nobody waits for loses its error. Close what you open, also when it fails.

**Calls to elsewhere**: a time limit, always. Retry only what is safe twice, a few times, with growing pauses. Never read "error" as "empty": a list that could not be loaded is not an empty list.

**Money and numbers**: whole cents or a decimal type, never a float. Round once, at the end, where the rule says. Zero is a value and not "missing" (`||` against `??`).

**Time**: keep it in UTC, show it local. "A day" depends on the zone. Ranges include the start and leave out the end. Take the clock as a parameter where it is tested.

**Input from outside**: check it once at the edge, then trust it inside. Look at who may see this record, not only at who is signed in. Never put secrets or personal data in logs, errors or addresses. Paths and commands are not put together from what a user wrote.

**Pages**: loading, empty, error and very long. A click twice sends once. Old answers must not overwrite newer ones. Clean up timers and listeners.

**Errors**: fail where it goes wrong, with what was being done and which id. What the user reads says what happened and what to do next.
