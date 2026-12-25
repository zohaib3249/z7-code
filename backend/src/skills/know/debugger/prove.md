# Proof: when you have a suspect, before you call it the cause

A cause is proven when it explains everything that was seen, also why it does NOT happen elsewhere, and when changing only that one thing changes the result.

1. Write the guess as a sentence that can turn out false: "The total is 0 because coupon.amount comes as text since 9e02f1c."
2. Say what you would see if it were true, and what if not. If both look the same, find another check.
3. Do the smallest check that tells them apart. Change one thing at a time.
4. Note the result, also when it was wrong: `guess | check | what came out | ruled out?`. This list keeps you from walking in circles.

Good checks, the cheap ones first:
- Read the whole error, to its last line and its innermost cause. Often the answer stands there.
- `git log -S'name'`, `git blame`, and what was deployed or set around the time it began. `git bisect run` when a command shows the mistake.
- One line of logging on each side of a hop, in a throwaway copy or script: what goes in, what comes out.
- The same input straight into the function, without everything around it.
- Turn the suspect off or replace it by a fixed value.

It comes and goes? Then look for time, order and shared things: two at once, a retry, a time zone, a cache, test order, a value that is sometimes missing. Repeat it 20 times and count, before and after. Wait for a condition, never for a number of seconds.

Three guesses were wrong? Stop. Write down only what is certain, and doubt what you took for granted: is this the code that runs, the database it reads, the branch that is deployed? If each fix would open a new hole, the design is the cause: say that instead of fixing a fourth time.

These are no causes: "a race condition" without which two, "bad data" without who wrote it, "a cache problem" without the key, "it works after a restart".

The fix goes where the wrong thing begins. A check further up that hides it is only added when bad input from outside can come again.
