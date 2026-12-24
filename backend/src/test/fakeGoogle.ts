// A small Google on this computer: its sign-in and the files that Meet made, as far as the app uses them.
// By hand: `node src/test/fakeGoogle.ts 4779`, start the app with Z7_GOOGLE_BASE=http://127.0.0.1:4779 and connect with the client below.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

export const CLIENT = { clientId: "1234-abc.apps.googleusercontent.com", secret: "GOCSPX-good-secret" };
const SCOPE = "https://www.googleapis.com/auth/drive.meet.readonly";

export class FakeGoogle {
  readonly asked: { method: string; path: string; query: Record<string, string>; form: Record<string, string> }[] = [];
  /** Statuses for the next requests to Drive. */
  next: (number | { status: number; reason: string })[] = [];
  /** The user takes the app's right away. */
  signedIn = true;
  /** What the user ticks. */
  scope = `openid email ${SCOPE}`;
  denies = false;
  readonly files: { id: string; name: string; createdTime: string; text: string }[] = [];
  private challenge = "";
  private back = "";
  private access = 0;
  private readonly server = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const query = Object.fromEntries(url.searchParams);
      const form = Object.fromEntries(new URLSearchParams(text));
      this.asked.push({ method: req.method!, path: url.pathname, query, form });
      const send = (code: number, value: unknown, headers = {}) => res.writeHead(code, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
      if (url.pathname === "/o/oauth2/v2/auth") {
        this.challenge = query.code_challenge!;
        this.back = query.redirect_uri!;
        const to = new URL(this.back);
        to.searchParams.set("state", query.state!);
        to.searchParams.set(this.denies ? "error" : "code", this.denies ? "access_denied" : "good-code");
        return void res.writeHead(302, { location: to.href }).end();
      }
      if (url.pathname === "/token") return this.token(form, send);
      if (url.pathname === "/revoke") return send(200, (this.signedIn = false));
      const odd = this.next.shift();
      if (typeof odd === "number") return send(odd, {}, odd === 429 ? { "retry-after": "0" } : {});
      if (odd) return send(odd.status, { error: { errors: [{ reason: odd.reason }] } });
      if (req.headers.authorization !== `Bearer access-${this.access}`) return send(401, {});
      const [, id, what] = /^\/drive\/v3\/files(?:\/([^/]+))?(?:\/(export))?$/.exec(url.pathname) ?? [];
      if (id === undefined) {
        const at = Number(query.pageToken ?? 0);
        const all = [...this.files].sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1));
        return send(200, { files: all.slice(at, at + 2).map(({ text: _, ...f }) => f), ...(at + 2 < all.length ? { nextPageToken: String(at + 2) } : {}) });
      }
      const file = this.files.find((f) => f.id === id);
      if (!file) return send(404, {});
      if (what === "export") return void res.writeHead(200, { "content-type": "text/plain" }).end(`﻿${file.text}`);
      send(200, { name: file.name, createdTime: file.createdTime });
    });
  });

  private token(f: Record<string, string>, send: (code: number, value: unknown) => void): void {
    if (f.client_id !== CLIENT.clientId || f.client_secret !== CLIENT.secret) return send(401, { error: "invalid_client" });
    const fresh = f.grant_type === "authorization_code";
    if (fresh ? f.code !== "good-code" || f.redirect_uri !== this.back || createHash("sha256").update(f.code_verifier ?? "").digest("base64url") !== this.challenge : !this.signedIn || f.refresh_token !== "refresh-1") return send(400, { error: "invalid_grant" });
    if (fresh) this.signedIn = true;
    this.access += 1;
    const idToken = ["{}", JSON.stringify({ email: "me@acme.test" }), "x"].map((p) => Buffer.from(p).toString("base64url")).join(".");
    send(200, { access_token: `access-${this.access}`, expires_in: 3600, scope: this.scope, token_type: "Bearer", ...(fresh ? { refresh_token: "refresh-1", id_token: idToken } : {}) });
  }

  /** Every access token stops working. */
  expire(): void {
    this.access += 100;
  }

  async start(port = 0): Promise<string> {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}

/** As Google Docs saves it: what Gemini wrote first, then every word. */
export const NOTES_AND_TRANSCRIPT = `📝 Notes
Dec 22, 2026
Report export, weekly
Invited Priya S Omar Haddad Abdullah K
Attachments Report export, weekly
Meeting records Transcript

Summary
The team agreed to stream the CSV export and to keep its columns.

📖 Transcript
Dec 22, 2026
Report export, weekly - Transcript
00:00:00

Priya S: Good, everybody is here. The export of the weekly report stops after thirty seconds for big customers.
Omar Haddad: We build the whole file in memory. I want to write it row by row instead.
Omar Haddad: That is one day of work, maybe two.
00:05:10

Abdullah K: Fine, but keep the columns: finance reads the file with a script.
Priya S: Decided then. Stream it, same columns, and at most five hundred thousand rows.
Omar Haddad: Do we need a line that says when it was cut off?
Abdullah K: Let me ask finance, I will tell you tomorrow.
00:10:02

Priya S: Can it be out by Thursday?
Omar Haddad: Thursday works. I also write the test for commas in names.
Transcription ended after 00:11:40

This editable transcript was computer generated and might contain errors. People can also change the text after it was created.
`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const google = new FakeGoogle();
  google.files.push(
    { id: "doc-export", name: "Report export, weekly - 2026/12/22 15:00 GMT+1 - Notes by Gemini", createdTime: "2026-12-22T14:20:00Z", text: NOTES_AND_TRANSCRIPT },
    { id: "doc-standup", name: "Standup (2026-12-21 at 09:30 GMT+1) – Transcript", createdTime: "2026-12-21T08:50:00Z", text: "Standup (2026-12-21 at 09:30 GMT+1) - Transcript\nAttendees\nOmar Haddad, Priya S\nTranscript\nOmar Haddad: I finish the filters today.\nPriya S: I look at the export problem.\n" },
    { id: "doc-planning", name: "Planning January (2026-12-18 at 11:00 GMT+1) – Transcript", createdTime: "2026-12-18T11:10:00Z", text: "Transcript\nPriya S: January is about reports.\nOmar Haddad: Then I move the login work.\nPriya S: Yes.\n" },
  );
  console.log(`Google for trying things: ${await google.start(Number(process.argv[2] ?? 4779))}  client: ${CLIENT.clientId} ${CLIENT.secret}`);
}
