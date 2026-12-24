/** Push on one side, `for await` on the other (one reader). */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private wake: (() => void) | undefined;
  private ended = false;

  push(item: T): void {
    if (this.ended) throw new Error("queue has ended");
    this.items.push(item);
    this.wake?.();
  }

  /** No more items. `discard` also drops what was not read yet. */
  end(discard = false): void {
    this.ended = true;
    if (discard) this.items.length = 0;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    for (;;) {
      while (this.items.length > 0) yield this.items.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }
}
