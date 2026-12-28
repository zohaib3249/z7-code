# Fit in: before you write, to find how this repo already does it

Find these, with a real file for each. Two or three searches each are enough.
- **The nearest neighbour.** The newest thing in the repo that does what you are about to do: another handler, page, job, migration. Follow its shape: where files lie, names, how it is registered, how it fails, how it is tested. Newest, because old ones may be the way they no longer want.
- **What is there to use.** Search for the verb and the noun of each helper you are about to write (`format`, `money`, `retry`, `parse`). Look in shared folders, then in the packages that are installed, then in what the language has. Something nearly right is made to fit, with its other callers in mind; a second one beside it is the last choice.
- **Who depends on it.** Every caller of what you change, and what else reads its output: tests, other files by name in a string, templates, settings, other repos.
- **How it is checked.** The real commands, from the package file, Makefile or the CI file.

How big should it be? As big as the whole goal needs: nothing missing, and nothing that somebody who knows this repo well would call unneeded.

Leave out, unless the task or a rule of the repo asks for it:
- a setting, parameter or switch nobody will use now
- an interface, base class, factory or wrapper with one user
- catching an error that can't come, or catching one only to log it and go on
- a check for a value the types or the caller already guarantee
- a fallback that hides that something is missing
- comments that say what the line says; docs, examples or summaries nobody asked for
- renaming, moving or formatting lines you don't need to touch
- a new package for what a few lines do
- keeping the old way beside the new one, when everything that uses it is in this repo

A comment is for a reason the code can't show. A name says what it is in the words of this repo.

Does something of yours replace old code? Delete the old code, its tests and its settings in the same change, as far as your change made them useless. What was dead before you came, you name and leave.
