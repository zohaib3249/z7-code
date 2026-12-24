import type { NetworkState } from "../../../shared/computer.ts";
import { isHere, type Place, type Senses } from "./senses.ts";

/** Shorter is not told: Claude Code itself tries again for about three minutes. */
const SURE_MS = 12_000;
/** While it is down: how often it is looked whether it is back, at first and later. */
const LOOK_MS = 20_000;
const LATER_MS = 60_000;
const FIRST_MS = 5 * 60_000;
/** Where knocking may tell nothing, it is tried with the work itself after so many minutes. */
const TRY_MINUTES = [1, 5, 15, 30, 30, 30];
/** After a new network came: knocking may not work in it. */
const JOINED_MS = 60_000;

export interface NetworkDeps {
  senses: Pick<Senses, "addresses" | "reach">;
  claude: Place | null;
  /** Another place on the internet, to tell whether everything is gone. Null = that would tell nothing here. */
  other: Place | null;
  now: () => number;
  changed: () => void;
}

/**
 * Is there a connection, and to Claude? Asks nobody as long as everything works: only when something failed, once after
 * the network changed and Claude has answered, and while it is down.
 */
export class Network {
  private readonly deps: NetworkDeps;
  private down: { state: Exclude<NetworkState, "ok">; since: number; /** Claude itself said so, or there is no network at all. */ sure: boolean; /** It is over then without knocking having helped. */ until: number | null; /** Knocking tells when it is back. */ knocks: boolean } | null = null;
  /** Something failed and it is not sure yet what. */
  private suspect: { since: number; claude: boolean } | null = null;
  private addresses: string | null;
  private noneSince: number | null = null;
  /** Can the connection be told by knocking? Null = not known in this network. */
  private tells: boolean | null = null;
  private lookedAt = 0;
  private back = 0;
  private tries = 0;
  private knocking: Promise<void> | null = null;

  constructor(deps: NetworkDeps) {
    this.deps = deps;
    this.addresses = deps.senses.addresses();
  }

  view(): { state: NetworkState; since: number | null; until: number | null } {
    return { state: this.down?.state ?? "ok", since: this.down?.since ?? null, until: this.down && !this.down.knocks ? this.down.until : null };
  }
  /** Agents wait for it. */
  get stops(): boolean {
    return this.down?.sure === true;
  }

  /** Claude answered. */
  worked(): void {
    this.suspect = null;
    this.tries = 0;
    if (this.down !== null) {
      // It was said to be gone, and it is not.
      this.tells = null;
      this.up();
    }
    const { claude, senses } = this.deps;
    if (this.tells !== null || claude === null) return;
    this.tells = false;
    void senses.reach(claude).then((yes) => (this.tells = yes));
  }

  /** Something could not be reached: Claude by a chat, or GitHub and the like. */
  failed(claude: boolean): void {
    if (this.down !== null) {
      if (claude && !this.down.sure) {
        this.down.sure = true;
        this.deps.changed();
      }
      return;
    }
    this.suspect = { since: this.suspect?.since ?? this.deps.now(), claude: claude || this.suspect?.claude === true };
    void this.look();
  }

  /** An answer broke off because Claude could not be reached for minutes. True = it waits and goes on. */
  async lost(): Promise<boolean> {
    if (this.down?.sure) return true;
    this.suspect = { since: 0, claude: true };
    await this.knocking;
    await this.look();
    if (this.stops) return true;
    this.suspect = null;
    const minutes = TRY_MINUTES[this.tries];
    if (minutes === undefined) return false;
    this.tries += 1;
    this.fall("claude", true, this.deps.now() + minutes * 60_000, false);
    return true;
  }

  /** Every few seconds. `slept` = the computer was asleep, so what looks wrong now may only be waking up. */
  async tick(slept = false): Promise<void> {
    const now = this.deps.now();
    const before = this.addresses;
    this.addresses = this.deps.senses.addresses();
    if (slept) {
      this.noneSince = null;
      if (this.suspect) this.suspect.since = now;
    }
    if (before !== this.addresses) {
      this.tells = null;
      this.lookedAt = 0;
    }
    // No network at all, and Claude is not on this computer.
    if (this.addresses === "" && !isHere(this.deps.claude)) {
      this.noneSince ??= now;
      if (now - this.noneSince >= SURE_MS && !(this.down?.state === "offline" && this.down.sure)) this.fall("offline", true, null, true);
      return;
    }
    const joined = before === "" && this.addresses !== null;
    this.noneSince = null;
    const { down } = this;
    if (down !== null) {
      if (joined) down.until = now + JOINED_MS;
      if (down.until !== null && now >= down.until) return this.up();
      if (!down.knocks || (this.back === 0 && now - this.lookedAt < (now - down.since < FIRST_MS ? LOOK_MS : LATER_MS))) return;
    } else if (this.suspect === null) return;
    await this.look();
  }

  private look(): Promise<void> {
    this.knocking ??= this.knock().finally(() => (this.knocking = null));
    return this.knocking;
  }
  private async knock(): Promise<void> {
    const { senses, claude, other, now } = this.deps;
    const known = claude !== null && this.tells !== false;
    if (!known && this.down === null) return void (this.suspect = null);
    if (claude === null) return;
    this.lookedAt = now();
    const yes = await senses.reach(claude);
    if (this.addresses === "" && !isHere(claude)) return;
    if (yes) {
      this.suspect = null;
      if (!this.down?.knocks) return;
      // Twice in a row, so a connection that comes and goes does not start everything.
      this.back += 1;
      if (this.back >= 2) this.up();
      return;
    }
    this.back = 0;
    if (this.suspect === null && this.down === null) return;
    const all = other !== null && !(await senses.reach(other));
    if (this.down) {
      const state = all ? "offline" : "claude";
      if (this.down.knocks && this.down.state !== state) {
        this.down.state = state;
        this.deps.changed();
      }
      return;
    }
    const suspect = this.suspect;
    if (suspect === null || now() - suspect.since < SURE_MS) return;
    // GitHub failed, and Claude can't be reached either; but nobody asked Claude, so only looks wait.
    if (!suspect.claude && !all) return void (this.suspect = null);
    this.suspect = null;
    // Only looks wait: not for long, because knocking may be what doesn't work here.
    if (!suspect.claude) return this.fall("offline", false, now() + FIRST_MS, true);
    // The same for Claude, until knocking worked once.
    const minutes = this.tells === true ? undefined : TRY_MINUTES[this.tries++];
    this.fall(all ? "offline" : "claude", true, minutes === undefined ? null : now() + minutes * 60_000, true);
  }

  private fall(state: Exclude<NetworkState, "ok">, sure: boolean, until: number | null, knocks: boolean): void {
    this.down = { state, sure, until, knocks, since: this.down?.since ?? this.deps.now() };
    this.back = 0;
    this.deps.changed();
  }
  private up(): void {
    this.down = null;
    this.back = 0;
    this.suspect = null;
    this.deps.changed();
  }
}
