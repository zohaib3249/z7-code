let now: Map<string, unknown> | null = null;

/**
 * What `work` reads from the disk is read once, however often it asks for it (see `once`). Only for work that waits for
 * nothing and writes none of what it reads: in between, no file can be another one for it.
 */
export function readOnce<T>(work: () => T): T {
  if (now !== null) return work();
  now = new Map();
  try {
    return work();
  } finally {
    now = null;
  }
}

/** The answer of before inside of one `readOnce`, else a new one. What fails is tried again. Nobody may change what it gives. */
export function once<T>(key: string, make: () => T): T {
  const known = now;
  if (known === null) return make();
  if (known.has(key)) return known.get(key) as T;
  const made = make();
  known.set(key, made);
  return made;
}
