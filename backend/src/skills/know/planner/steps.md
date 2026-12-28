# Steps: to write the steps so that whoever builds one needs nothing else

Whoever does a step sees that step and the test cases, was not in this talk, and knows this code less than you do now. All they need is in the step.

**Cut it like this**: each step can be checked by itself and leaves everything working. What others build on comes first: shape of the data, then what reads it, then what writes it, then what is seen. Two steps that touch the same file are one step or stand after each other. Few large steps are better than many small ones: a step is a whole part of the work with all its files and tests, as much as one agent builds in one go. Say in the context which steps can be built at the same time: those that share no file and don't need each other. A small change is one step.

**Each step has:**
- *Context*: what they must know. The example to follow, with file:line. The names, signatures and shapes made in an earlier step that this one uses, word for word. What must stay as it is. The trap you saw. The reason, when the obvious way would be wrong.
- *Files*: each with the function or part that changes, what it does now and what then. Exact words where they matter: a signature, a query, a key, a message a user reads.
- *Rule or skill* it has to follow, by name.
- *Done when*: a command and what it prints, or what can be seen. Not "it works".

Weak: "Add validation to the import and handle edge cases."

Good:
> **Refuse rows without a date**
> Context: follow `checkAmount` (src/import/check.ts:31): a check returns `Problem | null`, and `runChecks` collects them. Step 1 made `Row.date: string | null`. An empty line at the end of the file is no row and must stay allowed.
> src/import/check.ts: `checkDate(row: Row): Problem | null`, new; null when `row.date` can be read as YYYY-MM-DD, else `{ line, text: "Row 4 has no date. Write it like 2025-03-31." }`. `runChecks`: calls it after `checkAmount`.
> Done when: `npm test -- check` passes with the two new cases, and the 14 from before still do.

**Before you hand it over**, read it as the one who builds it:
- Is every wish of the user in a step or a test? Is there a step the goal doesn't need? Take it out.
- Does each name have the same spelling everywhere, and does it exist or is it made in an earlier step?
- Is there a "maybe", "as needed", "similar to above", "handle errors"? Say which and how.
- Is it as long as the change needs? A plan longer than its diff is too long.
