import { createHash, randomBytes } from "node:crypto";

const GOOD_MS = 5 * 60_000;

/** A yes for exactly one thing: good once, for a few minutes, in the memory of this app only. */
export class Tokens {
  private readonly open = new Map<string, { connection: string; what: string; until: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** `what` = all it is tied to: connection, database, tab, text. */
  give(connection: string, what: readonly unknown[]): string {
    for (const [token, { until }] of this.open) if (until < this.now()) this.open.delete(token);
    const token = randomBytes(24).toString("base64url");
    this.open.set(token, { connection, what: hash(connection, what), until: this.now() + GOOD_MS });
    return token;
  }
  /** Used up by asking, also when it was for something else. */
  take(token: string | null, connection: string, what: readonly unknown[]): boolean {
    const known = token === null ? undefined : this.open.get(token);
    if (token !== null) this.open.delete(token);
    return known !== undefined && known.until >= this.now() && known.what === hash(connection, what);
  }
  /** The connection is another one now. */
  forget(connection: string): void {
    for (const [token, known] of this.open) if (known.connection === connection) this.open.delete(token);
  }
}
const hash = (connection: string, what: readonly unknown[]) => createHash("sha256").update(JSON.stringify([connection, ...what])).digest("hex");
