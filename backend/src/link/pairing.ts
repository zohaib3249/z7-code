import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

/** Without letters and numbers that look alike. */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LINK_END = 10;
const CODE = 8;
export const CODE_MS = 5 * 60_000;
export const ANSWER_MS = 2 * 60_000;
export const TRIES = 5;

const word = (length: number) => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join("");
/** As typed: small letters, spaces and dashes don't matter. */
const plain = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const hashOf = (text: string): Buffer => createHash("sha256").update(text).digest();
const same = (a: string, b: string) => timingSafeEqual(hashOf(a), hashOf(b));

interface Ask {
  id: string;
  name: string;
  ticket: Buffer;
  until: number;
  state: "asked" | "yes" | "no";
}

/**
 * One link and code at a time, for one device. The end of the link and the code are both needed. Without the right end
 * nothing counts: else anybody who reaches the page could use up the tries of the user.
 */
export class Pairing {
  private invite: { end: string; code: string; until: number; tries: number } | null = null;
  private asked: Ask | null = null;
  private readonly now: () => number;
  private readonly changed: () => void;
  private timer: NodeJS.Timeout | undefined;
  spoiled: string | null = null;

  constructor(changed: () => void, now: () => number = Date.now) {
    this.changed = changed;
    this.now = now;
  }

  view() {
    this.tidy();
    const at = (ms: number) => new Date(ms).toISOString();
    return {
      invite: this.invite && { end: this.invite.end, code: `${this.invite.code.slice(0, 4)}-${this.invite.code.slice(4)}`, until: at(this.invite.until) },
      ask: this.asked?.state === "asked" ? { id: this.asked.id, name: this.asked.name, until: at(this.asked.until) } : null,
      spoiled: this.spoiled,
    };
  }

  open(): void {
    this.asked = null;
    this.spoiled = null;
    this.invite = { end: word(LINK_END), code: word(CODE), until: this.now() + CODE_MS, tries: 0 };
    this.tell();
  }

  close(): void {
    this.invite = this.asked = null;
    this.spoiled = null;
    this.tell();
  }

  /** The ticket it asks with for the answer; null = refused, and it isn't told why. */
  try(end: string, code: string, name: string): string | null {
    this.tidy();
    // Compared with something in any case, so the time says nothing.
    const invite = this.invite ?? { end: word(LINK_END), code: word(CODE), until: 0, tries: 0 };
    const [rightEnd, rightCode] = [same(plain(end), invite.end), same(plain(code), invite.code)];
    if (this.invite === null || !rightEnd) return null;
    if (!rightCode) {
      if (++this.invite.tries >= TRIES) {
        this.invite = null;
        this.spoiled = `The code was typed wrong ${TRIES} times, so it no longer works. Make a new one.`;
        this.tell();
      }
      return null;
    }
    this.invite = null;
    const ticket = randomBytes(32).toString("base64url");
    this.asked = { id: randomUUID(), name, ticket: hashOf(ticket), until: this.now() + ANSWER_MS, state: "asked" };
    this.tell();
    return ticket;
  }

  answer(id: string, yes: boolean): boolean {
    this.tidy();
    if (this.asked?.id !== id || this.asked.state !== "asked") return false;
    this.asked.state = yes ? "yes" : "no";
    this.asked.until = this.now() + ANSWER_MS;
    this.tell();
    return true;
  }

  /** What was answered. A yes is given out once. */
  take(ticket: string): { state: "asked" | "no" } | { state: "yes"; name: string } {
    this.tidy();
    const ask = this.asked;
    if (!ask || !timingSafeEqual(ask.ticket, hashOf(ticket))) return { state: "no" };
    if (ask.state !== "yes") return { state: ask.state };
    this.asked = null;
    return { state: "yes", name: ask.name };
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private tidy(): void {
    if (this.invite && this.invite.until <= this.now()) {
      this.invite = null;
      this.spoiled = "The code was not used within 5 minutes. Make a new one when the device is at hand.";
    }
    if (this.asked && this.asked.until <= this.now()) this.asked = null;
  }

  private tell(): void {
    clearTimeout(this.timer);
    const next = Math.min(this.invite?.until ?? Infinity, this.asked?.until ?? Infinity);
    if (next !== Infinity) {
      this.timer = setTimeout(() => (this.tidy(), this.tell()), Math.max(0, next - this.now()) + 50);
      this.timer.unref();
    }
    this.changed();
  }
}
