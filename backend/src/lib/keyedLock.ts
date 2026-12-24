/**
 * Per-key promise queue: calls with the same key run one at a time, in call order;
 * different keys run in parallel. Used as the per-thread lock (run manager) and the
 * per-folder / per-repo lock (checkpoints, branch rename). Replaces T3's Effect KeyedLock.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    // Start after the previous call settles, whether it succeeded or failed.
    const result = prev.then(fn, fn);
    // Cleanup runs in the first reaction on `result`, registered before the caller's `await`, so the
    // key is already gone when the caller resumes. The tail never rejects: one failure does not
    // poison the queue.
    const settle = () => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
    const tail: Promise<void> = result.then(settle, settle);
    this.tails.set(key, tail);
    return result;
  }

  /**
   * True while a call for this key is running or waiting; false as soon as the caller of the last
   * call resumes. A hint only (e.g. for the UI): to decide whether to start a run, do the check
   * inside `run(key, …)`, where no other call on the key can interleave.
   */
  isBusy(key: string): boolean {
    return this.tails.has(key);
  }

  /** Number of keys with work queued (for tests and leak checks). */
  get size(): number {
    return this.tails.size;
  }
}
