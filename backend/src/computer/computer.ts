import type { DatabaseSync } from "node:sqlite";
import { clock } from "../../../shared/clock.ts";
import { type ComputerView, gigabytes, SOON_MINUTES } from "../../../shared/computer.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { OutsideStop, Stops } from "../limits/stops.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { SettingsStore } from "../settings/store.ts";
import { Awake, type StartHolder } from "./awake.ts";
import type { Lid } from "./lid.ts";
import { Network } from "./network.ts";
import { placesOf, type Power, type Senses } from "./senses.ts";

const TICK_MS = 5000;
/** Longer between two looks, and the computer was asleep. */
const SLEPT_MS = 60_000;
/** What the user calls it. */
const THIS = process.platform === "darwin" ? "This Mac" : "This computer";
const THIS_LOWER = process.platform === "darwin" ? "this Mac" : "this computer";
/** How often the battery is read: while something works or it runs on battery, and otherwise. While it stops the agents at every look: the user plugs it in and wants to go on. */
const POWER_MS = 60_000;
const POWER_IDLE_MS = 5 * 60_000;
const MEMORY_MS = 30_000;
const DISK_MS = 60_000;
/** For a page that is open, a number may be this old. */
const PAGE_MS = 10_000;
/** So many looks without an answer, and what was known before counts no more. */
const MISSED = 2;
/** The Mac stays awake this long after the last work: often the next begins at once. */
const LINGER_MS = 60_000;
/** Battery: said so much before the mark, few agents from so much before it, over again so much above it. */
const WARN_AT = 5;
const FEW_AT = 10;
const CLEAR = 5;
const FEW = 2;
/** Without a mark the Mac is still not kept awake below this. */
const LOWEST = 10;
const GB = 1e9;
const LOW = 10 * GB;
const FULL = 3 * GB;
/** Free again only when it is so much more. */
const MORE = 1 * GB;
const LATE_MS = 2 * 60_000;
const START_MS = 3000;

export interface ComputerDeps {
  db: DatabaseSync;
  settings: SettingsStore;
  changes: Changes;
  senses: Senses;
  /** Null = the Mac is never kept awake here. */
  startHolder: StartHolder | null;
  /** Null = it can't work with the lid closed here. */
  lid?: Lid | null;
  /** What Claude Code gets, so it is looked where Claude really is. */
  env: NodeJS.ProcessEnv;
  /** Where data and the agents' copies are. */
  folders: () => string[];
  stops: () => Pick<Stops, "look" | "hold" | "all">;
  runs: () => Pick<RunManager, "working" | "startWaiting">;
  /** The connection is back: look at once at what was left out. */
  onBack?: () => void;
  now?: () => number;
}

/** Takes care of this computer while agents work. It reads, and starts nothing but the program that keeps the Mac awake. */
export class Computer {
  private readonly deps: ComputerDeps;
  private readonly now: () => number;
  readonly network: Network;
  private readonly awake: Awake;
  private readonly lid: Lid | null;
  private readonly lidAwake: Awake;
  private timer: NodeJS.Timeout | undefined;
  private off: (() => void) | undefined;
  private closed = false;
  private started = false;
  private lastTick: number | null = null;
  private ticking: Promise<void> | null = null;

  private power: Power | null = null;
  private readonly read = { power: 0, memory: 0, disk: 0 };
  private readonly missed = { power: 0, memory: 0 };
  private batteryLow: boolean;
  private batteryWarned = false;
  private pressure: number | null = null;
  private shortSeen = 0;
  private short = false;
  private startAnyway = false;
  private free: number | null = null;
  private disk: "ok" | "low" | "full" = "ok";
  /** Questions to Claude outside of the chats. */
  private asking = 0;
  private lastWork: number | null = null;
  private why: string | null = null;
  private told = "";

  constructor(deps: ComputerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    const { claude, other } = placesOf(deps.env);
    this.network = new Network({ senses: deps.senses, claude, other, now: this.now, changed: () => this.networkChanged() });
    this.awake = new Awake(deps.startHolder, this.now, () => this.tell());
    this.lid = deps.lid ?? null;
    this.lidAwake = new Awake(this.lid?.hold ?? null, this.now, () => this.tell(), process.platform === "win32" ? "Windows did not let the app change what closing the lid does, so closing it puts this computer to sleep. The setting may be managed for you. Set it yourself: Control Panel, Power Options, “Choose what closing the lid does”." : "This doesn’t work right now, so closing the lid puts the Mac to sleep. Switch it off and on again to give the permission anew.");
    // Stopped before a restart: it goes on only when the battery is clearly above the mark.
    this.batteryLow = deps.db.prepare("SELECT 1 FROM limit_stops WHERE why = 'battery'").get() !== undefined;
  }

  /** Before the chats go on, so none starts that has to stop at once. Never takes long. */
  async start(): Promise<void> {
    let late: NodeJS.Timeout | undefined;
    const tidy = this.deps.settings.get().lidToo ? this.lid?.tidy() : undefined;
    await Promise.race([Promise.all([this.tick(), tidy]), new Promise<void>((r) => (late = setTimeout(r, START_MS)))]);
    clearTimeout(late);
    this.started = true;
    this.off = this.deps.changes.listen((what) => {
      if (what === "settings") this.decide();
    });
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }
  /** The chats are there. */
  follow(): void {
    this.decide();
  }
  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.off?.();
    this.awake.set(false, false);
    this.lidAwake.set(false, false);
  }

  // ---------- what others ask ----------

  /** Why all agents wait, for `Stops`. */
  outside(): OutsideStop[] {
    const out: OutsideStop[] = [];
    if (this.batteryLow) out.push({ why: "battery", text: `${THIS} runs on battery and is below your mark of ${this.deps.settings.get().stopAtBattery ?? LOWEST}%.`, ends: "it has power again", until: null });
    if (this.network.stops) {
      const { state, until } = this.network.view();
      out.push({ why: "offline", ...(state === "offline" ? { text: "The internet can’t be reached from this computer.", ends: "the connection is back" } : { text: "Claude can’t be reached right now.", ends: "Claude can be reached again" }), until: until === null ? null : new Date(until).toISOString() });
    }
    return out;
  }
  /** How many agents may work at the same time now. `most` = the setting. */
  atOnce(most: number): number {
    if (this.short && !this.startAnyway) return 0;
    return Math.min(most, this.fewer()?.most ?? most);
  }
  /** GitHub, Jira and the like can't be asked now. */
  isOffline(): boolean {
    return this.network.view().state === "offline";
  }
  /** Why nothing big is put on the disk now. Null = go ahead. */
  async noRoom(what: string): Promise<string | null> {
    if (this.now() - this.read.disk > PAGE_MS) await this.readDisk();
    return this.disk !== "full" || this.free === null ? null : `Only ${gigabytes(this.free)} are free on this disk, so ${what}. Free some space, for example with “Copies of repos” in Settings, then try again.`;
  }
  /** Claude works on something that is no chat. */
  async during<T>(work: () => Promise<T>): Promise<T> {
    this.asking += 1;
    try {
      return await work();
    } finally {
      this.asking -= 1;
    }
  }

  /** For the page. It brings new numbers when the last ones are old. */
  view(): ComputerView {
    if (this.started && !this.closed && this.now() - Math.min(this.read.power, this.read.memory, this.read.disk) > PAGE_MS) void this.tick(true);
    return this.picture();
  }
  /** Work on with the lid closed. Switching it on asks for the permission if it is not there, switching it off gives it back. */
  async setLid(on: boolean): Promise<void> {
    const { lid } = this;
    if (lid === null) throw new AppError("conflict", "The app can do this only on a Mac or on Windows.");
    if (on && !lid.allowed()) await lid.ask();
    this.deps.settings.update({ lidToo: on });
    this.decide();
    if (on) return;
    // It needs the permission to let the Mac sleep again.
    await this.lidAwake.ended();
    await lid.giveBack().finally(() => this.tell());
  }
  goOnWithShortMemory(): void {
    this.startAnyway = true;
    this.deps.runs().startWaiting();
    this.tell();
  }

  // ---------- the clock ----------

  /** One at a time. `fresh` = somebody looks. Never rejects. */
  tick(fresh = false): Promise<void> {
    this.ticking ??= this.once(fresh)
      .catch((err: unknown) => console.error("could not look at this computer", err))
      .finally(() => (this.ticking = null));
    return this.ticking;
  }
  private async once(fresh: boolean): Promise<void> {
    if (this.closed) return;
    const now = this.now();
    const slept = this.lastTick !== null && (now - this.lastTick > SLEPT_MS || now < this.lastTick);
    this.lastTick = now;
    if (slept) Object.assign(this.read, { power: 0, memory: 0, disk: 0 });
    const busy = this.lastWork !== null || this.batteryLow;
    const due = (what: keyof Computer["read"], every: number) => now - this.read[what] >= (fresh ? Math.min(every, PAGE_MS) : every);
    await Promise.all([
      this.network.tick(slept),
      ...(due("power", this.batteryLow && this.missed.power === 0 ? 0 : busy || this.power?.onPower === false ? POWER_MS : POWER_IDLE_MS) ? [this.readPower()] : []),
      ...((busy || this.short || fresh) && due("memory", MEMORY_MS) ? [this.readMemory()] : []),
      ...(due("disk", DISK_MS) ? [this.readDisk()] : []),
    ]);
    this.decide();
  }

  private async readPower(): Promise<void> {
    this.read.power = this.now();
    const power = await this.deps.senses.power().catch(() => null);
    this.missed.power = power === null ? this.missed.power + 1 : 0;
    if (power !== null || this.missed.power >= MISSED) this.power = power;
  }
  private async readMemory(): Promise<void> {
    this.read.memory = this.now();
    const pressure = await this.deps.senses.pressure().catch(() => null);
    this.missed.memory = pressure === null ? this.missed.memory + 1 : 0;
    if (pressure !== null || this.missed.memory >= MISSED) this.pressure = pressure;
    // Twice in a row, both ways.
    const isShort = this.pressure === 4;
    this.shortSeen = isShort === this.short ? 0 : this.shortSeen + 1;
    if (this.shortSeen < 2 && this.pressure !== null) return;
    this.short = isShort;
    this.shortSeen = 0;
    if (!isShort) this.startAnyway = false;
  }
  private async readDisk(): Promise<void> {
    this.read.disk = this.now();
    const all = await Promise.all([...new Set(this.deps.folders())].map((f) => this.deps.senses.free(f).catch(() => null)));
    const known = all.filter((n) => n !== null);
    this.free = known.length === 0 ? null : Math.min(...known);
    const { free, disk } = this;
    const under = (mark: number, was: boolean) => free !== null && free < (was ? mark + MORE : mark);
    this.disk = under(FULL, disk === "full") ? "full" : under(LOW, disk !== "ok") ? "low" : "ok";
    if (free === null || disk === this.disk || this.disk === "ok") return;
    if (this.disk === "full") this.notify("disk", "The disk is almost full", `Only ${gigabytes(free)} are free. Agents make no new copies of repos and install nothing until there is more. See Settings, “This computer”.`);
    else if (disk === "ok") this.notify("disk", "The disk is getting full", `${gigabytes(free)} are free. Agents need room for copies of repos. See Settings, “This computer”, for what can go.`);
  }

  // ---------- what follows from it ----------

  private decide(): void {
    if (this.closed) return;
    const { settings, runs, stops } = this.deps;
    const { stopAtBattery: mark, stayAwake, displayToo } = settings.get();
    const { power } = this;
    const few = this.told;
    const wasLow = this.batteryLow;
    this.batteryLow = power !== null && !power.onPower && mark !== null && power.percent < (wasLow ? mark + CLEAR : mark);
    if (this.batteryLow && !wasLow) this.notify("battery", "All agents stopped", `The battery is at ${power!.percent}%, below your mark of ${mark}%. Plug ${THIS_LOWER} in, and they go on by themselves.`);
    const near = power !== null && !power.onPower && mark !== null && power.percent < mark + WARN_AT;
    if (near && !this.batteryLow && !this.batteryWarned && !wasLow) this.notify("battery-near", `The battery is at ${power.percent}%`, `All agents stop below ${mark}%, as you set it. Plug ${THIS_LOWER} in to let them work on.`);
    this.batteryWarned = near;

    if (!this.started) return;
    if (this.batteryLow !== wasLow) stops().look();

    const work = this.work();
    if (work !== null) this.lastWork = this.now();
    else if (this.lastWork !== null && this.now() - this.lastWork >= LINGER_MS) this.lastWork = null;
    this.why = work;
    const lasts = power === null || power.onPower || (!this.batteryLow && power.percent >= (mark ?? LOWEST));
    const stays = lasts && (stayAwake === "always" || (stayAwake === "work" && this.lastWork !== null));
    this.awake.set(stays, displayToo);
    this.lidAwake.set(stays && this.lidOn(), false);
    this.tell();
    if (this.told !== few) runs().startWaiting();
  }

  private lidOn(): boolean {
    return this.deps.settings.get().lidToo && this.lid?.allowed() === true;
  }

  private networkChanged(): void {
    if (this.closed || !this.started) return;
    const { stops, runs, onBack } = this.deps;
    const { state } = this.network.view();
    if (this.network.stops && runs().working() > 0) this.notify("offline", state === "offline" ? "This computer is offline" : "Claude can’t be reached", "The agents wait and go on by themselves when the connection is back.");
    stops().look();
    if (state === "ok") onBack?.();
    this.tell();
  }

  private fewer(): ComputerView["fewer"] {
    const { settings } = this.deps;
    const { agentsAtOnce, stopAtBattery: mark } = settings.get();
    if (this.power === null || this.power.onPower || agentsAtOnce <= FEW) return null;
    if (this.power.lowPower === true) return { most: FEW, why: `${THIS} saves power` };
    return mark !== null && this.power.percent < mark + FEW_AT ? { most: FEW, why: "The battery is getting low" } : null;
  }

  /** What the Mac has to stay awake for. Null = nothing. What waits for the user, or for more than a while, is not work. */
  private work(): string | null {
    const { db, stops, runs } = this.deps;
    const agents = runs().working();
    if (agents > 0) return agents === 1 ? "1 agent works" : `${agents} agents work`;
    const hold = stops().hold();
    if (this.asking > 0 && hold === null) return "Claude works on something for a page";
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM chat_programs WHERE state = 'running'").get() as { n: number };
    if (n > 0) return n === 1 ? "1 program of a chat runs" : `${n} programs of chats run`;
    const now = this.now();
    const [from, to] = [new Date(now - LATE_MS).toISOString(), new Date(now + SOON_MINUTES * 60_000).toISOString()];
    // Everything is stopped for longer: what is planned would only wait too.
    if (hold !== null && (hold.waits || hold.until === null || hold.until > to)) return null;
    const { at } = db
      .prepare(
        `SELECT MIN(at) AS at FROM (
           SELECT next_at AS at FROM laters WHERE missed = 0 AND next_at BETWEEN ?1 AND ?2
           UNION ALL SELECT next_at FROM automations WHERE enabled = 1 AND next_at BETWEEN ?1 AND ?2
           UNION ALL SELECT r.usage_limit_reset_at FROM threads t JOIN runs r ON r.thread_id = t.id AND r.ordinal = (SELECT MAX(ordinal) FROM runs WHERE thread_id = t.id AND status NOT IN ('queued', 'cancelled'))
             WHERE t.run_state = 'limited' AND t.archived_at IS NULL AND t.deleted_at IS NULL AND r.stop_requested_at IS NULL AND r.usage_limit_reset_at BETWEEN ?1 AND ?2)`,
      )
      .get(from, to) as { at: string | null };
    return at === null ? null : `Something is planned for ${clock(at)}`;
  }

  private picture(): ComputerView {
    const { state, since, until } = this.network.view();
    const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
    return {
      awake: { on: this.awake.on, why: this.why, problem: this.awake.problem, lid: this.lid && { on: this.lidOn(), problem: this.lidAwake.problem } },
      battery: this.power && { percent: this.power.percent, onPower: this.power.onPower, lowPower: this.power.lowPower },
      network: { state, since: iso(since), until: iso(until) },
      disk: this.free === null ? null : { free: Math.round(this.free / 1e8) * 1e8, level: this.disk },
      memory: this.pressure === null ? null : this.short ? "short" : this.pressure === 1 ? "ok" : "tight",
      fewer: this.deps.stops().all().some((s) => s.why === "battery") ? null : this.fewer(),
      line: this.line(),
      ...(process.platform === "win32" ? { windows: true as const } : {}),
    };
  }
  private line(): ComputerView["line"] {
    if (!this.started) return null;
    const { stops, db } = this.deps;
    const held = stops().all().find((s) => s.why === "battery" || s.why === "offline");
    if (held) return { text: `${held.text} Agents wait and go on by themselves ${held.until === null ? `once ${held.ends}` : `at ${clock(held.until)}`}.`, past: null, holds: true };
    if (this.short && !this.startAnyway && db.prepare("SELECT 1 FROM runs WHERE status = 'queued' AND queue_held = 0 LIMIT 1").get()) return { text: `${THIS} is short of memory, so no further agents start until it is better. Closing other programs helps.`, past: "memory", holds: false };
    if (this.disk === "full" && this.free !== null) return { text: `Only ${gigabytes(this.free)} are free on this disk. Agents make no new copies of repos and install nothing until there is more.`, past: null, holds: false };
    return null;
  }

  private tell(): void {
    const now = JSON.stringify(this.picture());
    if (now === this.told || this.closed) return;
    this.told = now;
    this.deps.changes.tell("computer");
  }
  private notify(id: string, title: string, text: string): void {
    const at = new Date(this.now()).toISOString();
    this.deps.db.prepare("INSERT OR IGNORE INTO limit_notices (id, title, text, at) VALUES (?, ?, ?, ?)").run(`computer:${id}:${at}`, title, text, at);
    this.deps.changes.tell("computer");
  }
}
