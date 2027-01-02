import type { ProgramLimits } from "../../../shared/limits.ts";
import { PROVIDERS } from "../../../shared/providers.ts";
import type { OtherId } from "../providers/others/programs.ts";
import type { ProgramUsage } from "../providers/others/usage.ts";
import type { Changes } from "../lib/changes.ts";

/** A page that is open asks often; the program is asked at most this often. */
const PAGE_MS = 2 * 60_000;

interface Look {
  askedAt: number;
  asking: Promise<void> | null;
  windows: ProgramLimits["windows"];
  problem: string | null;
}

/** How much of the plans of the other programs is used. Only to look at: nothing stops because of it. */
export class OtherLimits {
  private readonly read: (id: OtherId, account: string) => Promise<ProgramUsage>;
  private readonly changes: Pick<Changes, "tell">;
  private readonly now: () => number;
  private readonly looks = new Map<string, Look>();

  constructor(read: (id: OtherId, account: string) => Promise<ProgramUsage>, changes: Pick<Changes, "tell">, now: () => number = Date.now) {
    this.read = read;
    this.changes = changes;
    this.now = now;
  }

  /** What is known. It is asked for beside that, and then the page is told. */
  of(id: OtherId, account: string, again = false): Omit<ProgramLimits, "account"> {
    const key = `${id}:${account}`;
    let look = this.looks.get(key);
    if (!look) this.looks.set(key, (look = { askedAt: Number.NEGATIVE_INFINITY, asking: null, windows: [], problem: null }));
    if (look.asking === null && (again || this.now() - look.askedAt > PAGE_MS)) this.ask(look, id, account);
    return { windows: look.windows, problem: look.problem, asking: look.asking !== null };
  }

  /** Asked now, or joins the asking that goes on. Never rejects. */
  async fresh(id: OtherId, account: string): Promise<Omit<ProgramLimits, "account">> {
    this.of(id, account, true);
    await this.looks.get(`${id}:${account}`)?.asking;
    return this.of(id, account);
  }

  private ask(look: Look, id: OtherId, account: string): void {
    look.askedAt = this.now();
    look.asking = this.read(id, account)
      .then(
        ({ windows, problem }) => {
          const at = new Date(this.now()).toISOString();
          look.windows = windows.map((w) => ({ ...w, at }));
          look.problem = problem;
        },
        (err: unknown) => {
          console.error(`could not ask ${PROVIDERS[id]} how much is used`, err);
          look.problem = `${PROVIDERS[id]} didn’t say how much is used. Press Refresh to ask again.`;
        },
      )
      .finally(() => {
        look.asking = null;
        this.changes.tell("limits");
      });
  }
}
