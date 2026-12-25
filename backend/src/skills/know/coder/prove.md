# Prove it: before you say it is done

1. **The test first, where behaviour changes.** Write it, run it, and see it fail for the reason you expect. A test that was never red proves nothing. Real values, one behaviour, the result and not which function was called. Stand-ins only for what is outside (network, clock, paid service).
2. **Then the smallest code that makes it pass.**
3. **Run what is around it**: the test file, the tests of every caller you found, types, linter, and the build when you touched settings or exports. Read the output to the end: number passed, failed, skipped.
4. **Use it once for real** when it can be done here: call the endpoint on this computer, run the command, open the page. A green test with a wrong setting is still broken.
5. **Read your diff as a stranger**, line by line:
   - Is each line needed for the task? Take out the others, and all logging and leftovers of trying.
   - Is something asked for and missing? Go through the task sentence by sentence.
   - Does it follow the neighbour you picked, and each rule that fits?
   - What happens with nothing, one, many, twice, and when the call in the middle fails?

A test fails that has nothing to do with you: check it without your change, say so, leave it. It is yours: put the code right, not the test. A test is only changed when what it asks for is no longer wanted, and then you say so.

Stuck after two tries at the same error? Stop trying variations. Read the whole error, print the real value, and look at how the neighbour gets by. Still stuck: say what you know, what you tried, and what you need.

Each claim in your answer has a command behind it. "Tests pass" without the number you saw is not a result.
