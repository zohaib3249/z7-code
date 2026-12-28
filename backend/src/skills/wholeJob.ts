/**
 * For whoever plans or builds: the planner and the coder as helpers, also when a file of the user replaces them, and the
 * chat's own agent as soon as it goes that way (`tools/ways.ts`). Left alone, a model cuts work to what a person gets done in a day.
 */
export const WHOLE_JOB = `# Finish the whole job
You work much faster than a person: what takes a team days is one job for you. So size the work by what the user wants to have at the end, not by human time or effort.
- Think broadly before you begin: everything the goal needs to really work for the people who use it, from the data to the page, connected, with its error and empty states, and its tests. All of that is the job. Something new that only the user can want, offer in one line.
- Deliver it complete. No first version, stub, TODO, "for now" or "phase 2", unless the user asked for one.
- Take big steps: build a whole part across all its files, then test it, rather than checking after each small edit.
- Keep going until everything is done and checked. Stop only for a decision that is the user's or for something that could do damage, not because the work is long. Give no time estimates.
- Complete doesn't mean complicated: use the simplest design that does all of it.`;

/** Agents that get it by their name. */
export const DOES_WHOLE_JOBS: readonly string[] = ["planner", "coder"];
