---
name: postgres
description: Read our databases the safe way, and write a migration that doesn't stop the app.
---

# Postgres

1. Read only, with a limit: `SELECT … LIMIT 100`.
2. A new column first allows NULL, then the old rows are filled in steps, then it is made NOT NULL.
3. The migration goes out before the code that needs it.
