// Types only: the frontend reads them through shared/team.ts.

export interface GoogleView {
  /** `none` = not connected. */
  state: "none" | "ok" | "signed-out" | "unreachable";
  email: string | null;
  /** The user's own OAuth client; no secret. */
  clientId: string | null;
  /** One press is enough: the app has a registration at Google already, its own or one from before. */
  ready: boolean;
  /** The sign-in page is open and nobody came back yet. */
  waiting: boolean;
  /** Why the last sign-in did not work, for the user. */
  problem: string | null;
  checkedAt: string | null;
}

export interface GoogleTranscript {
  id: string;
  /** Without the date and "Transcript". */
  title: string;
  at: string;
  /** Its name in Google Drive. */
  name: string;
}
export interface GoogleTranscripts {
  transcripts: GoogleTranscript[];
  /** For older ones. */
  next: string | null;
}
