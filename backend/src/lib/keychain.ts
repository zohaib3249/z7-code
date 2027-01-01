import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { AppError } from "./errors.ts";
import { exec } from "./exec.ts";
import { KeyedLock } from "./keyedLock.ts";
import { OLD_NAME } from "./oldName.ts";

/** Where tokens live. Never in the database, a log or a command line. */
export interface Secrets {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  /** Gone afterwards, also when it wasn't there. */
  remove(name: string): Promise<void>;
}

const SERVICE = "z7-code";
/** Where they were before the app got its name. What is found there moves over at the first look. */
const OLD_SERVICE = OLD_NAME;
const NAME = /^[a-z0-9][a-z0-9:._-]{0,120}$/i;
/** `security -i` reads lines of at most 4096 letters, and sealing adds a few. */
const MAX_VALUE = 2_800;
/** Its own number for "no such entry". */
const NOT_FOUND = 44;
const KEY_BYTES = 32;

/** Where a saved token is, in the user's words: off the Mac it is a sealed file of the app. */
export const KEPT_IN = process.platform === "darwin" ? "the Keychain" : "the app’s saved sign-ins";

const LOCKED = "The Keychain of this Mac did not answer. Unlock it (open the app Keychain Access), then try again.";

/**
 * The macOS Keychain. Any program of the user can ask `security` for what is in it, so with a `keyFile` it only holds
 * sealed values: the key is in the app's folder, where agents can't read (`lock.ts`). `program` = Apple's `security`;
 * another one in tests.
 */
export class Keychain implements Secrets {
  private readonly program: string;
  private readonly keyFile: string | null;
  /** Where there is no Keychain. */
  private readonly file: string | null;
  private readonly turns = new KeyedLock();
  private readonly tidied = new Set<string>();

  constructor(program = "/usr/bin/security", keyFile: string | null = null, /** Keep them in this file in place of the Keychain. Only with a `keyFile`. */ file: string | null = null) {
    this.program = program;
    this.file = file;
    this.keyFile = keyFile;
  }

  get(name: string): Promise<string | null> {
    checkName(name);
    return this.turns.run(name, async () => {
      const key = this.key();
      const sealed = key && (await this.read(serviceOf(key), name));
      if (sealed) {
        const value = open(key, name, sealed);
        if (value === null) throw new AppError("internal", "A saved sign-in can't be read any more. Sign in again in Settings.");
        await this.tidy(name, value);
        return value;
      }
      const before = key && (await this.read(serviceOf(key, OLD_SERVICE), name));
      if (before) {
        const value = open(key, name, before);
        if (value === null) throw new AppError("internal", "A saved sign-in can't be read any more. Sign in again in Settings.");
        await this.seal(name, value).catch(() => console.error(`the saved sign-in "${name}" could not be moved yet; it is tried again the next time`));
        return value;
      }
      const plain = (await this.read(SERVICE, name)) ?? (await this.read(OLD_SERVICE, name));
      if (plain === null) return null;
      const value = Buffer.from(plain, "base64").toString("utf8");
      // From before values were sealed. The old one only goes once the new one is there.
      if (this.keyFile !== null) await this.seal(name, value).catch(() => console.error(`the saved sign-in "${name}" could not be sealed yet; it is tried again the next time`));
      return value;
    });
  }

  async set(name: string, value: string): Promise<void> {
    checkName(name);
    if (Buffer.byteLength(value) > MAX_VALUE) throw new AppError("bad_request", "This token or password is too long to keep. Use a shorter one.");
    await this.turns.run(name, () => (this.keyFile === null ? this.write(SERVICE, name, Buffer.from(value, "utf8").toString("base64")) : this.seal(name, value)));
  }

  async remove(name: string): Promise<void> {
    checkName(name);
    await this.turns.run(name, async () => {
      const key = this.key();
      const all = [...(key ? [serviceOf(key), serviceOf(key, OLD_SERVICE)] : []), SERVICE, OLD_SERVICE];
      for (const service of all) await this.drop(service, name);
    });
  }

  private async seal(name: string, value: string): Promise<void> {
    const key = this.key() ?? newKey(this.keyFile!);
    await this.write(serviceOf(key), name, close(key, name, value));
    for (const service of [serviceOf(key, OLD_SERVICE), SERVICE, OLD_SERVICE]) await this.drop(service, name);
  }

  /** An open copy that could not be removed when it was sealed. Looked for once. */
  private async tidy(name: string, value: string): Promise<void> {
    if (this.tidied.has(name)) return;
    this.tidied.add(name);
    const plain = await this.read(SERVICE, name).catch(() => null);
    if (plain !== null && Buffer.from(plain, "base64").toString("utf8") === value) await this.drop(SERVICE, name).catch(() => this.tidied.delete(name));
  }

  /** Null = nothing was ever sealed here. */
  private key(): Buffer | null {
    if (this.keyFile === null || !existsSync(this.keyFile)) return null;
    const key = readFileSync(this.keyFile);
    if (key.length !== KEY_BYTES) throw new AppError("internal", "The saved sign-ins can't be read, because a file in the folder of Z7 Code is damaged. Put that folder back from a backup, or remove sign-ins.key from it and sign in again in Settings.");
    return key;
  }

  private kept(): Record<string, string> {
    return existsSync(this.file!) ? (JSON.parse(readFileSync(this.file!, "utf8")) as Record<string, string>) : {};
  }
  private keep(all: Record<string, string>): void {
    writeFileSync(`${this.file}.new`, JSON.stringify(all), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file!);
  }

  private async read(service: string, name: string): Promise<string | null> {
    if (this.file !== null) return this.kept()[`${service} ${name}`] ?? null;
    const { code, stdout, missing } = await exec(this.program, ["find-generic-password", "-s", service, "-a", name, "-w"], { timeoutMs: 60_000 });
    if (missing) throw new AppError("internal", "Tokens are kept in the Keychain of macOS, and this computer has none.");
    if (code === NOT_FOUND) return null;
    if (code !== 0) throw new AppError("internal", LOCKED);
    return stdout.trim();
  }

  private async write(service: string, name: string, word: string): Promise<void> {
    if (this.file !== null) return this.keep({ ...this.kept(), [`${service} ${name}`]: word });
    // Through its input, so it never stands in the list of running programs.
    // `-T`: only `security` reads it without asking the user.
    await this.feed(`add-generic-password -U -s ${service} -a ${name} -T ${this.program} -w ${word}\n`);
    // With `-i` a failure does not show in the exit code.
    if ((await this.read(service, name)) !== word) throw new AppError("internal", LOCKED);
  }

  private async drop(service: string, name: string): Promise<void> {
    if (this.file !== null) {
      const { [`${service} ${name}`]: old, ...rest } = this.kept();
      return old === undefined ? undefined : this.keep(rest);
    }
    const { code } = await exec(this.program, ["delete-generic-password", "-s", service, "-a", name], { timeoutMs: 60_000 });
    if (code !== 0 && code !== NOT_FOUND) throw new AppError("internal", LOCKED);
  }

  private feed(line: string): Promise<void> {
    return feedSecurity(this.program, line);
  }
}

/** One command for `security`, through its input. It never says by itself that it failed. */
export function feedSecurity(program: string, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, ["-i"], { stdio: ["pipe", "ignore", "ignore"], timeout: 60_000 });
    const failed = () => reject(new AppError("internal", LOCKED));
    child.on("error", failed);
    child.stdin.on("error", failed);
    child.on("close", () => resolve());
    child.stdin.end(line);
  });
}

/** Per key, so a second Z7 Code with a folder of its own neither reads nor overwrites these. */
const serviceOf = (key: Buffer, service = SERVICE) => `${service}.${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;

function newKey(file: string): Buffer {
  const key = randomBytes(KEY_BYTES);
  // Complete or not there; and never in place of one that another start just made.
  writeFileSync(`${file}.new`, key, { mode: 0o600 });
  try {
    linkSync(`${file}.new`, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return readFileSync(file);
  } finally {
    rmSync(`${file}.new`, { force: true });
  }
  return key;
}

function close(key: Buffer, name: string, value: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(name));
  const text = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), text]).toString("base64");
}
/** For what is too long for the Keychain and lies in a file of the app instead: it says nothing without the key. */
export const sealFor = (keyFile: string, name: string, value: string): string => close(existsSync(keyFile) ? readFileSync(keyFile) : newKey(keyFile), name, value);
export const unsealFrom = (keyFile: string, name: string, word: string): string | null => (existsSync(keyFile) ? open(readFileSync(keyFile), name, word) : null);

/** Null = made with another key, or changed since. */
function open(key: Buffer, name: string, word: string): string | null {
  const all = Buffer.from(word, "base64");
  try {
    const d = createDecipheriv("aes-256-gcm", key, all.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(name)).setAuthTag(all.subarray(12, 28));
    return Buffer.concat([d.update(all.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function checkName(name: string): void {
  if (!NAME.test(name)) throw new Error(`not a name for a secret: ${name}`);
}

/** Only in memory, for tests. */
export class MemorySecrets implements Secrets {
  readonly values = new Map<string, string>();
  async get(name: string) {
    return this.values.get(name) ?? null;
  }
  async set(name: string, value: string) {
    this.values.set(name, value);
  }
  async remove(name: string) {
    this.values.delete(name);
  }
}
