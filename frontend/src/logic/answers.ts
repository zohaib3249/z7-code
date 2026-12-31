import type { ChangedWhat } from "../../../shared/protocol.ts";

/** Diffs can be long, so only so many. */
const MOST = 300;

interface Known {
  data: unknown;
  /** Nothing it is about has changed since: it is how things are now. */
  fresh: boolean;
  about: readonly ChangedWhat[];
}

/**
 * What the server said, so a page that is opened again shows it at once. The server tells what changes: until then an
 * answer is as good as a new one.
 */
export class Answers {
  private readonly all = new Map<string, Known>();
  /** How often each thing changed; `lost` = the connection was gone, so anything may have. */
  private readonly times = new Map<ChangedWhat, number>();
  private lost = 0;
  private readonly most: number;

  constructor(most = MOST) {
    this.most = most;
  }

  /** Null = the connection is back after a loss. */
  changed(what: ChangedWhat | null): void {
    if (what === null) this.lost += 1;
    else this.times.set(what, (this.times.get(what) ?? 0) + 1);
    for (const known of this.all.values()) if (what === null || known.about.includes(what)) known.fresh = false;
  }

  /** How things stand when something is asked. Given back with the answer: a change on the way makes that an old one. */
  mark(about: readonly ChangedWhat[]): string {
    return [this.lost, ...about.map((a) => this.times.get(a) ?? 0)].join(" ");
  }

  keep(key: string, data: unknown, about: readonly ChangedWhat[], mark: string): void {
    this.all.delete(key);
    // Nobody tells when one that is about nothing changes.
    this.all.set(key, { data, about, fresh: about.length > 0 && mark === this.mark(about) });
    if (this.all.size > this.most) this.all.delete(this.all.keys().next().value!);
  }

  has(key: string): boolean {
    return this.all.has(key);
  }
  /** `old` = also one that may no longer be so. */
  get(key: string, old: boolean): unknown {
    const known = this.all.get(key);
    return known && (old || known.fresh) ? known.data : undefined;
  }
}
