import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { ProviderId } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { feedSecurity } from "../lib/keychain.ts";
import { HOMES, writePrivate } from "./homes.ts";
import { system } from "../system/index.ts";

/** A sign-in as the program keeps it. Never in a log, a message or an answer to the page. */
export interface SignIn {
  text: string;
  /** Can be worked with, now or after the program has made it new. */
  usable: boolean;
  /** Claude refused it, so Claude Code emptied it. A copy of it is just as dead. */
  ended: boolean;
  /** The later one is the newer one: with each new one the one before may stop working. */
  stamp: number;
  who: string | null;
}

const NOT_FOUND = 44;
const SERVICE = "Claude Code-credentials";
/** `security -i` cuts longer lines. */
const MAX_LINE = 4_000;

/** Reads and writes the sign-ins of the programs, wherever each keeps them. */
export class SignIns {
  private readonly security: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly keychain: boolean;

  constructor({ security = "/usr/bin/security", env = process.env, keychain = system.setup.keychain }: { security?: string | undefined; env?: NodeJS.ProcessEnv; keychain?: boolean } = {}) {
    this.security = security;
    this.env = env;
    this.keychain = keychain;
  }

  /** `folder` null = the one this computer has anyway. */
  async read(provider: ProviderId, folder: string | null): Promise<SignIn | null> {
    if (provider === "claude" && this.keychain) {
      const kept = await this.find(this.serviceOf(folder));
      if (kept !== null) return claudes(kept);
    }
    const path = this.fileOf(provider, folder);
    try {
      return READ[provider]!(readFileSync(path, "utf8"), statSync(path).mtimeMs);
    } catch {
      return null;
    }
  }

  async write(provider: ProviderId, folder: string | null, text: string): Promise<void> {
    if (provider !== "claude" || !this.keychain) return writePrivate(this.fileOf(provider, folder), text);
    await this.put(this.serviceOf(folder), text);
  }
  private async put(service: string, text: string): Promise<void> {
    // Beside it Claude Code keeps the sign-ins of tool servers: they stay.
    text = JSON.stringify({ ...rawOf((await this.find(service)) ?? ""), ...rawOf(text) });
    const line = `add-generic-password -U -a "${this.user()}" -s "${service}" -X "${Buffer.from(text, "utf8").toString("hex")}"\n`;
    if (line.length > MAX_LINE) throw new AppError("internal", "This sign-in is too long to be put back. Sign in again.");
    await feedSecurity(this.security, line);
    if ((await this.find(service)) !== text) throw new AppError("internal", "The Keychain of this Mac did not take the sign-in. Unlock it (open the app Keychain Access), then try again.");
  }

  /** Of an account of the app, when it is removed. */
  async drop(provider: ProviderId, folder: string): Promise<void> {
    if (provider === "claude" && this.keychain) {
      const { code } = await exec(this.security, ["delete-generic-password", "-s", this.serviceOf(folder), "-a", this.user()], { timeoutMs: 60_000 });
      if (code !== 0 && code !== NOT_FOUND) throw new AppError("internal", "The Keychain of this Mac did not answer. Unlock it (open the app Keychain Access), then try again.");
    }
    rmSync(this.fileOf(provider, folder), { force: true });
  }

  /** What the script `claude-account` kept under this name. */
  async ofScript(name: string): Promise<SignIn | null> {
    const kept = this.keychain ? await this.find(`claude-account:${name}`) : null;
    return kept === null ? null : claudes(kept);
  }

  async writeScript(name: string, text: string): Promise<void> {
    if (this.keychain) await this.put(`claude-account:${name}`, text);
  }

  /** Also when it says nothing useful. */
  async isThere(provider: ProviderId, folder: string | null): Promise<boolean> {
    return (provider === "claude" && this.keychain && (await this.find(this.serviceOf(folder))) !== null) || existsSync(this.fileOf(provider, folder));
  }

  private fileOf(provider: ProviderId, folder: string | null): string {
    const home = HOMES[provider]!;
    return join(folder === null ? home.usual(this.env) : join(folder, home.inside), home.signIn);
  }
  /** As Claude Code names it: with a few letters of the folder's path once it is told one. */
  private serviceOf(folder: string | null): string {
    const at = folder ?? this.env.CLAUDE_CONFIG_DIR;
    return at ? `${SERVICE}-${createHash("sha256").update(at.normalize("NFC")).digest("hex").slice(0, 8)}` : SERVICE;
  }
  private user(): string {
    return (this.env.USER || userInfo().username).replace(/["\\\n]/g, "");
  }
  private async find(service: string): Promise<string | null> {
    const { code, stdout } = await exec(this.security, ["find-generic-password", "-a", this.user(), "-w", "-s", service], { timeoutMs: 60_000 });
    if (code === NOT_FOUND) return null;
    if (code !== 0) throw new AppError("internal", "The Keychain of this Mac did not answer. Unlock it (open the app Keychain Access), then try again.");
    const said = stdout.trim();
    // It writes what has other signs in it as numbers.
    return /^(0x)?([0-9a-f]{2})+$/i.test(said) ? Buffer.from(said.replace(/^0x/, ""), "hex").toString("utf8") : said;
  }
}

type Raw = Record<string, unknown>;
const rawOf = (text: string): Raw | null => {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : null;
  } catch {
    return null;
  }
};
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const NOTHING = (text: string): SignIn => ({ text, usable: false, ended: false, stamp: 0, who: null });

/** What Claude Code keeps, read. */
export function claudes(text: string): SignIn {
  const oauth = rawOf(text)?.claudeAiOauth as Raw | undefined;
  if (!oauth || !isText(oauth.accessToken)) return { ...NOTHING(text), ended: oauth?.refreshToken === "" };
  const expires = Number(oauth.expiresAt) || 0;
  const ends = Number(oauth.refreshTokenExpiresAt) || Infinity;
  // Only the sign-in itself: beside it Claude Code keeps those of tool servers.
  return { text: JSON.stringify({ claudeAiOauth: oauth }), usable: isText(oauth.refreshToken) ? ends > Date.now() : expires > Date.now(), ended: false, stamp: expires, who: null };
}

const READ: Partial<Record<ProviderId, (text: string, changedAt: number) => SignIn>> = {
  claude: claudes,
  codex: (text, changedAt) => {
    const raw = rawOf(text);
    const tokens = raw?.tokens as Raw | null | undefined;
    if (!isText(tokens?.refresh_token)) return { ...NOTHING(text), usable: isText(raw?.OPENAI_API_KEY), stamp: changedAt };
    return { text, usable: true, ended: false, stamp: Date.parse(String(raw?.last_refresh)) || changedAt, who: mailIn(tokens.id_token) };
  },
  gemini: (text, changedAt) => {
    const raw = rawOf(text);
    return { text, usable: isText(raw?.refresh_token), ended: false, stamp: Number(raw?.expiry_date) || changedAt, who: mailIn(raw?.id_token) };
  },
  opencode: (text, changedAt) => {
    const names = Object.keys(rawOf(text) ?? {});
    return { text, usable: names.length > 0, ended: false, stamp: changedAt, who: names.length === 0 ? null : names.slice(0, 3).join(", ") };
  },
};

/** The address that stands readable in it. */
function mailIn(token: unknown): string | null {
  if (!isText(token)) return null;
  const mail = rawOf(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))?.email;
  return isText(mail) ? mail : null;
}
