# Facts: to find out how it works today and what a change would touch

1. **Start at what sets it off**: a click, a request, a message, a time. Then go call by call to what comes out: the row, the answer, the mail, the page. Open each file; a name is not proof of what it does. Note `file:line, function, what goes in, what comes out`.
2. **Where the data comes from and goes to.** For each table, stream, bucket, API and setting on the way: its name, its fields that matter, who else writes and reads it, here and in other repos.
3. **Who would feel it.** Callers, tests, pages, jobs, exports, reports, and things that name it in a string. For each: goes on as it is, must change, or could not look.
4. **What is there already.** The part of the repo that does nearly this, and the newest example of the same kind of change (`git log` finds it): which files did that one touch? A list of files that are always touched together is worth more than any guess.
5. **Why it is like this.** Something odd usually has a reason: `git log -S`, `git blame`, a comment, a test with a strange name. Find it before you plan it away.
6. **How it is checked and brought out**: test commands, migrations, switches, what must be there before what.

Mark each fact: seen in the code (file:line), told by a page or a person, or taken for granted. The last kind either gets checked or goes under "open".

Where two ways would work, compare them on: how much changes, what can break, how to go back, what it costs later. Take one and say why in a sentence. The user decides only when it changes what they get, what it costs, or a risk they carry.
