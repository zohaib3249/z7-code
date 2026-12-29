import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ofName, readMeeting, type Meeting } from "../context/meeting.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { Secrets } from "../lib/keychain.ts";
import type { GoogleTranscripts, GoogleView } from "./types.ts";

const SECRET = "google";
/** Only files that Google Meet made, only to read. */
export const MEET_FILES = "https://www.googleapis.com/auth/drive.meet.readonly";
export const SIGNED_IN = "/api/google/signed-in";
const TIMEOUT_MS = 20_000;
const MAX_WAIT_MS = 10_000;
const SIGN_IN_MS = 10 * 60_000;
const STALE_MS = 10 * 60_000;
const MAX_TEXT = 10 * 1024 * 1024;
const DOC = "application/vnd.google-apps.document";

export interface GoogleClient {
  clientId: string;
  secret: string;
}

interface Row {
  client_id: string;
  email: string;
  state: "ok" | "signed-out" | "unreachable";
  checked_at: string;
}
type Raw = Record<string, any>;
interface Kept {
  secret: string;
  refresh: string;
}

/** Google's addresses. `base` = one stand-in for all of them. */
const places = (base?: string) => ({ signIn: base ? `${base}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth", token: `${base ?? "https://oauth2.googleapis.com"}/token`, revoke: `${base ?? "https://oauth2.googleapis.com"}/revoke`, files: `${base ?? "https://www.googleapis.com"}/drive/v3/files` });

/** The user's Google account, for one thing: reading transcripts that Google Meet saved. */
export class Google {
  private readonly db: DatabaseSync;
  private readonly secrets: Secrets;
  private readonly changes: Changes;
  private readonly at: ReturnType<typeof places>;
  private pending: { state: string; verifier: string; clientId: string; secret: string; back: string; until: number } | null = null;
  private problem: string | null = null;
  /** Only in memory; Google gives a new one every hour. */
  private access: { token: string; until: number } | null = null;
  private checking = false;

  /** Comes with the app. */
  private readonly own: GoogleClient | null;

  constructor(db: DatabaseSync, secrets: Secrets, changes: Changes, base?: string, own: GoogleClient | null = null) {
    this.db = db;
    this.secrets = secrets;
    this.changes = changes;
    this.at = places(base);
    this.own = own;
  }

  view(): GoogleView {
    const row = this.row();
    const more = { waiting: this.pending !== null && this.pending.until > Date.now(), problem: this.problem };
    if (!row) return { state: "none", email: null, clientId: null, ready: this.own !== null, ...more, checkedAt: null };
    if (Date.now() - Date.parse(row.checked_at) > STALE_MS) void this.check();
    return { state: row.state, email: row.email, clientId: row.client_id, ready: true, ...more, checkedAt: row.checked_at };
  }

  /** The address of Google's sign-in page. `client` null = the one that was used before, else the one of the app. `port` = ours, where Google sends the user back to. */
  async start(client: GoogleClient | null, port: number): Promise<{ url: string }> {
    let clientId = client?.clientId.trim() ?? "";
    let secret = client?.secret.trim() ?? "";
    if (client === null) {
      const [row, kept] = [this.row(), await this.kept()];
      if (row && kept) [clientId, secret] = [row.client_id, kept.secret];
      else if (this.own) ({ clientId, secret } = this.own);
      else throw new AppError("conflict", "What the app needs to sign in at Google is not on this computer any more. Choose the file from Google again.");
    }
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new AppError("bad_request", "Paste the whole client ID. It ends with .apps.googleusercontent.com.");
    if (!/^[\w-]{10,200}$/.test(secret)) throw new AppError("bad_request", "Paste the whole client secret, without spaces.");
    const random = () => randomBytes(32).toString("base64url");
    const p = { state: random(), verifier: random(), clientId, secret, back: `http://127.0.0.1:${port}${SIGNED_IN}`, until: Date.now() + SIGN_IN_MS };
    this.pending = p;
    this.problem = null;
    this.changes.tell("google");
    const url = new URL(this.at.signIn);
    const query = { client_id: clientId, redirect_uri: p.back, response_type: "code", scope: `openid email ${MEET_FILES}`, state: p.state, code_challenge: createHash("sha256").update(p.verifier).digest("base64url"), code_challenge_method: "S256", access_type: "offline", prompt: "consent" };
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return { url: url.href };
  }

  /** The user came back from Google. Only once, and only for the sign-in that was started here. Rejects with words for them. */
  async signedIn(query: URLSearchParams): Promise<void> {
    const p = this.pending;
    if (!p || query.get("state") !== p.state || p.until < Date.now()) throw new AppError("bad_request", "This sign-in is too old or was not started here. Go back to Z7 Code and start it again.");
    this.pending = null;
    try {
      if (query.get("error") !== null) throw new AppError("bad_request", query.get("error") === "access_denied" ? "You did not allow it, so nothing was connected. If Google said the app is blocked, ask the person who runs your Google Workspace to allow Z7 Code." : "Google stopped the sign-in. Check the client ID and try again.");
      const answer = await this.token({ grant_type: "authorization_code", code: query.get("code") ?? "", code_verifier: p.verifier, redirect_uri: p.back, client_id: p.clientId, client_secret: p.secret });
      if (!String(answer.scope ?? "").split(" ").includes(MEET_FILES)) throw new AppError("bad_request", "The box for files of Google Meet was not ticked, so there is nothing to read. Sign in again and tick it.");
      if (typeof answer.refresh_token !== "string") throw new AppError("bad_request", "Google did not let the app stay signed in. Sign in again.");
      await this.secrets.set(SECRET, JSON.stringify({ secret: p.secret, refresh: answer.refresh_token } satisfies Kept));
      this.db.prepare("INSERT OR REPLACE INTO google (id, client_id, email, state, checked_at) VALUES (1, ?, ?, 'ok', ?)").run(p.clientId, emailIn(answer.id_token), new Date().toISOString());
      this.keepAccess(answer);
      // Shows at once when Drive is not switched on for the client.
      await this.list(null);
    } catch (err) {
      this.problem = err instanceof AppError ? err.message : "The sign-in did not work. Try again.";
      throw err;
    } finally {
      this.changes.tell("google");
    }
  }

  async disconnect(): Promise<GoogleView> {
    const kept = await this.kept();
    // Also there. When Google is away it is still gone from here.
    if (kept) await fetch(this.at.revoke, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(5_000), body: new URLSearchParams({ token: kept.refresh }) }).catch(() => {});
    await this.secrets.remove(SECRET);
    this.db.prepare("DELETE FROM google").run();
    this.access = null;
    this.pending = null;
    this.problem = null;
    this.changes.tell("google");
    return this.view();
  }

  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    await this.list(null)
      .catch(() => {}) // the state is kept
      .finally(() => (this.checking = false));
  }

  /** The user asked for it: also shows when it was tried. */
  async checkNow(): Promise<GoogleView> {
    await this.check();
    this.changes.tell("google");
    return this.view();
  }

  /** Newest first. With this right Google shows only files that Meet made, so their names, in any language, don't matter. */
  async list(next: string | null): Promise<GoogleTranscripts> {
    const raw = JSON.parse(await this.ask(this.at.files, { q: `mimeType = '${DOC}' and trashed = false`, orderBy: "createdTime desc", pageSize: "25", fields: "nextPageToken,files(id,name,createdTime)", supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(next === null ? {} : { pageToken: next }) })) as Raw;
    this.problem = null;
    return {
      transcripts: ((raw.files ?? []) as Raw[]).map((f) => {
        const named = ofName(String(f.name));
        return { id: String(f.id), title: named.title || String(f.name), at: named.at ?? String(f.createdTime), name: String(f.name) };
      }),
      next: typeof raw.nextPageToken === "string" ? raw.nextPageToken : null,
    };
  }

  async read(id: string): Promise<Meeting & { link: string }> {
    if (!/^[\w-]{5,200}$/.test(id)) throw new AppError("bad_request", "This is no transcript in Google Drive.");
    const about = JSON.parse(await this.ask(`${this.at.files}/${id}`, { fields: "name,createdTime", supportsAllDrives: "true" })) as Raw;
    const text = await this.ask(`${this.at.files}/${id}/export`, { mimeType: "text/plain" });
    const meeting = readMeeting(String(about.name), text);
    return { ...meeting, at: meeting.at ?? (typeof about.createdTime === "string" ? about.createdTime : null), link: `https://docs.google.com/document/d/${id}` };
  }

  // ---------- asking ----------

  private async ask(address: string, query: Record<string, string>): Promise<string> {
    const row = this.row();
    if (!row) throw new AppError("conflict", "Google is not connected. Connect it in Settings.");
    const url = new URL(address);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    try {
      for (let n = 1; ; n++) {
        const res = await reach(url, { headers: { authorization: `Bearer ${await this.accessToken(row)}` } });
        const text = await body(res);
        if (res.ok) {
          this.became(row, "ok");
          return text;
        }
        const why = reasonsIn(text);
        if (res.status === 401 && n === 1) {
          this.access = null;
          continue;
        }
        if (res.status === 401) throw new SignedOut();
        if (res.status === 429 || (res.status === 403 && /rateLimitExceeded|RATE_LIMIT/i.test(why))) {
          const wait = Number(res.headers.get("retry-after") ?? "2") * 1000;
          if (n >= 3 || !(wait <= MAX_WAIT_MS)) throw new AppError("busy", "Google asks us to slow down. Try again in a few minutes.");
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        if (/accessNotConfigured|SERVICE_DISABLED/.test(why)) throw new AppError("bad_request", "The Google Drive API is not switched on for your project. Switch it on in the Google Cloud console (step 2 of the steps), wait a minute, and try again.");
        if (res.status === 403) throw new AppError("bad_request", "Google does not let your account read this. Ask the person who runs your Google Workspace.");
        if (res.status === 404) throw new AppError("not_found", "This transcript is not in Google Drive any more, or your account can't see it.");
        if (res.status >= 500) throw new Away("Google has a problem right now. Try again in a few minutes.");
        throw new AppError("bad_request", "Google refused this. Try again, or save the transcript as a file and add that.");
      }
    } catch (err) {
      if (err instanceof SignedOut) {
        this.access = null;
        this.became(row, "signed-out");
        throw new AppError("conflict", "Google ended the sign-in. Sign in again in Settings.");
      }
      if (err instanceof Away) this.became(row, "unreachable");
      throw err;
    }
  }

  private async accessToken(row: Row): Promise<string> {
    if (this.access && this.access.until > Date.now()) return this.access.token;
    const kept = await this.kept();
    if (!kept) throw new SignedOut();
    this.keepAccess(await this.token({ grant_type: "refresh_token", refresh_token: kept.refresh, client_id: row.client_id, client_secret: kept.secret }));
    return this.access!.token;
  }

  private async token(form: Record<string, string>): Promise<Raw> {
    const res = await reach(new URL(this.at.token), { method: "POST", body: new URLSearchParams(form) });
    const text = await body(res);
    if (res.status >= 500) throw new Away("Google has a problem right now. Try again in a few minutes.");
    let raw: Raw = {};
    try {
      raw = JSON.parse(text) as Raw;
    } catch {
      // said below
    }
    if (res.ok && typeof raw.access_token === "string") return raw;
    if (raw.error === "invalid_client" || raw.error === "unauthorized_client") throw new AppError("bad_request", "Google does not know this client ID and secret. Copy both again from the Google Cloud console.");
    if (raw.error === "invalid_grant" && form.grant_type === "refresh_token") throw new SignedOut();
    throw new AppError("bad_request", "Google did not finish the sign-in. Start it again.");
  }

  private keepAccess(answer: Raw): void {
    this.access = { token: String(answer.access_token), until: Date.now() + (Number(answer.expires_in ?? 3600) - 60) * 1000 };
  }

  private async kept(): Promise<Kept | null> {
    const text = await this.secrets.get(SECRET);
    return text === null ? null : (JSON.parse(text) as Kept);
  }

  private became(before: Row, state: Row["state"]): void {
    this.db.prepare("UPDATE google SET state = ?, checked_at = ? WHERE client_id = ? AND email = ?").run(state, new Date().toISOString(), before.client_id, before.email);
    if (before.state !== state) this.changes.tell("google");
  }

  private row(): Row | undefined {
    return this.db.prepare("SELECT * FROM google WHERE id = 1").get() as unknown as Row | undefined;
  }
}

/** From the file "client_secret_….json" that Google lets one download. Null = it is something else. */
export function readClient(text: string): GoogleClient | null {
  try {
    const { installed } = JSON.parse(text) as { installed?: { client_id?: unknown; client_secret?: unknown } };
    return typeof installed?.client_id === "string" && typeof installed.client_secret === "string" ? { clientId: installed.client_id, secret: installed.client_secret } : null;
  } catch {
    return null;
  }
}
/** The one that was put into the app when it was built. For a program on a computer Google does not count it as a secret. */
export function ownClient(given: string | undefined): GoogleClient | null {
  if (given) return readClient(given);
  try {
    return readClient(readFileSync(join(import.meta.dirname, "client.json"), "utf8"));
  } catch {
    return null;
  }
}

class SignedOut extends Error {}
class Away extends AppError {
  constructor(message: string) {
    super("busy", message);
  }
}

async function reach(url: URL, init: RequestInit): Promise<Response> {
  try {
    // A page that sends us elsewhere would get the token too.
    return await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Away("Google can't be reached. Check your internet connection and try again.");
  }
}

async function body(res: Response): Promise<string> {
  const text = await res.text().catch(() => {
    throw new Away("The answer of Google broke off. Try again.");
  });
  if (text.length > MAX_TEXT) throw new AppError("bad_request", "This document is too big to be a transcript. Copy the part you need and paste it.");
  return text;
}

/** Google's own short names for what is wrong. */
function reasonsIn(text: string): string {
  try {
    const { error } = JSON.parse(text) as { error?: { status?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } };
    return [error?.status, ...(error?.errors ?? []).map((e) => e.reason), ...(error?.details ?? []).map((d) => d.reason)].filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

/** It came straight from Google over its own connection, so its signature needs no check. */
function emailIn(idToken: unknown): string {
  try {
    const { email } = JSON.parse(Buffer.from(String(idToken).split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown };
    return typeof email === "string" ? email : "";
  } catch {
    return "";
  }
}
