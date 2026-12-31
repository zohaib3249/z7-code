/**
 * The same thing looked up once for all who ask for it at the same time. While one look goes on, the next waits, and all
 * that come meanwhile get that one: nobody gets an answer that was begun before they asked. It is shared, so not to be changed.
 */
export class Together<T> {
  private readonly next = new Map<string, Promise<T>>();
  private readonly going = new Map<string, Promise<void>>();

  /** One is asked for and has not begun yet. */
  waits(key: string): boolean {
    return this.next.has(key);
  }

  run(key: string, work: () => Promise<T>): Promise<T> {
    const known = this.next.get(key);
    if (known) return known;
    // Questions of one page come one right after the other.
    const mine = (this.going.get(key) ?? new Promise<void>((r) => void setImmediate(r))).then(() => {
      this.next.delete(key);
      const now = work();
      const over = now.then(() => {}, () => {}).then(() => void (this.going.get(key) === over && this.going.delete(key)));
      this.going.set(key, over);
      return now;
    });
    this.next.set(key, mine);
    return mine;
  }
}
