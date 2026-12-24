import type { Snapshots } from "../git/snapshots.ts";

/** Counts how many lines change while Claude works on a step of its list. Close, not exact: it looks while Claude goes on. */
export class StepLines {
  private readonly snapshots: Pick<Snapshots, "treeOf" | "linesBetween">;
  private readonly folder: string;
  private readonly tell: (step: string, lines: number) => void;
  private step: string | null = null;
  /** What the folder held when the step began. */
  private began: string | null = null;
  private work: Promise<void> = Promise.resolve();
  private waiting = false;

  constructor(snapshots: Pick<Snapshots, "treeOf" | "linesBetween">, folder: string, tell: (step: string, lines: number) => void) {
    this.snapshots = snapshots;
    this.folder = folder;
    this.tell = tell;
  }

  /** `changed` = something was done that may have changed files. */
  look(step: string | null, changed: boolean): void {
    if (step === this.step) {
      if (changed && step !== null && !this.waiting) this.next(step);
      return;
    }
    this.step = step;
    this.next(step);
  }

  /** The last count. */
  async done(): Promise<void> {
    if (this.step !== null) this.next(this.step);
    await this.work;
  }

  private counted: string | null = null;
  /** From the times a step was worked on before: Claude comes back to one, for example after a comment. */
  private readonly earlier = new Map<string, number>();

  private next(step: string | null): void {
    this.waiting = true;
    this.work = this.work.then(async () => {
      this.waiting = false;
      try {
        const now = await this.snapshots.treeOf(this.folder);
        if (this.counted !== null && this.began !== null) {
          const lines = (this.earlier.get(this.counted) ?? 0) + (await this.snapshots.linesBetween(this.folder, this.began, now));
          this.tell(this.counted, lines);
          if (step !== this.counted) this.earlier.set(this.counted, lines);
        }
        if (step !== this.counted) [this.counted, this.began] = [step, now];
      } catch (err) {
        console.error("could not count the lines of a step", err);
      }
    });
  }
}
