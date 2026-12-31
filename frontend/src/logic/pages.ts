import { plainError } from "./errors.ts";

export interface PagesState<P> {
  pages: readonly P[];
  /** There are more. */
  more: boolean;
  busy: boolean;
  error: string | null;
}

/**
 * A list that comes page by page. When its first page comes anew, the others that were opened are asked again too and all
 * change at once: a row that moved on is then in one of them.
 */
export class Pages<P> {
  private readonly ask: (after: string) => Promise<P>;
  private readonly nextOf: (page: P) => string | null;
  private readonly listeners = new Set<() => void>();
  private state: PagesState<P> = { pages: [], more: false, busy: false, error: null };
  private newest: P | null = null;
  private wanted = 1;
  /** Only the last walk counts. */
  private turn = 0;

  constructor(ask: (after: string) => Promise<P>, nextOf: (page: P) => string | null) {
    this.ask = ask;
    this.nextOf = nextOf;
  }

  getState = (): PagesState<P> => this.state;
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  first(page: P): void {
    if (page === this.newest) return;
    this.newest = page;
    void this.walk();
  }
  more = (): void => {
    if (this.state.busy || !this.state.more) return;
    this.wanted = this.state.pages.length + 1;
    this.put({ ...this.state, busy: true, error: null });
    void this.walk();
  };
  /** Only the first page again. */
  restart = (): void => {
    this.turn += 1;
    this.wanted = 1;
    if (this.newest !== null) this.show([this.newest]);
  };

  private async walk(): Promise<void> {
    const mine = ++this.turn;
    const { pages } = this.state;
    const all = pages[0] === this.newest ? [...pages] : [this.newest!];
    try {
      for (let next = this.nextOf(all.at(-1)!); all.length < this.wanted && next !== null; next = this.nextOf(all.at(-1)!)) {
        all.push(await this.ask(next));
        if (mine !== this.turn) return;
      }
      this.show(all);
    } catch (err) {
      if (mine !== this.turn) return;
      // What was opened stays, under the newest first page.
      const { busy } = this.state;
      this.show([this.newest!, ...this.state.pages.slice(1)], busy ? plainError(err) : null);
    }
  }
  private show(pages: readonly P[], error: string | null = null): void {
    this.wanted = pages.length;
    this.put({ pages, more: this.nextOf(pages.at(-1)!) !== null, busy: false, error });
  }
  private put(state: PagesState<P>): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

/** The rows of all pages, each once. */
export function rowsOf<P, R>(pages: readonly P[], of: (page: P) => readonly R[], keyOf: (row: R) => string | number): R[] {
  const seen = new Set<string | number>();
  return pages.flatMap(of).filter((row) => !seen.has(keyOf(row)) && seen.add(keyOf(row)));
}
