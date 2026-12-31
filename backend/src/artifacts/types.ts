/** "component" = a page made of one React component; "page" = one HTML page. */
export const KINDS = ["component", "page", "document", "diagram", "picture", "table", "code"] as const;
export type ArtifactKind = (typeof KINDS)[number];

export interface ArtifactRow {
  id: string;
  title: string;
  kind: ArtifactKind;
  /** Of code. */
  language: string | null;
  projectId: string | null;
  /** The repo it was made for, by name. */
  repo: string | null;
  threadId: string | null;
  /** The chat it was made in; its name stays when the chat is deleted. */
  chat: string | null;
  chatGone: boolean;
  version: number;
  size: number;
  /** How it begins, for a small picture of it. */
  start: string;
  /** There is a picture of this version, light or dark. */
  light: boolean;
  dark: boolean;
  pinned: boolean;
  unfinished: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
export interface ArtifactVersion {
  n: number;
  by: "claude" | "user";
  /** What was done, in a few words. */
  note: string;
  at: string;
  size: number;
  /** So many passwords or keys were taken out. */
  secrets: number;
  /** Claude was stopped while it wrote it. */
  unfinished: boolean;
}
export interface ArtifactFile {
  name: string;
  type: string;
  size: number;
}
export interface ArtifactView {
  artifact: ArtifactRow;
  /** The one that is shown. */
  version: number;
  text: string;
  files: ArtifactFile[];
  versions: ArtifactVersion[];
}
/** A page made of a component: ready for the closed frame, or why not, with the line in its text. */
export interface ArtifactPage {
  html: string | null;
  mistakes: { text: string; line: number | null }[];
}
/** One that Claude is writing right now. */
export interface ArtifactWriting {
  callId: string;
  /** Null = a new one. */
  id: string | null;
  title: string;
  kind: ArtifactKind;
  language: string | null;
  /** So many letters are there. The text itself is asked for in parts, `artifacts.writingText`. */
  size: number;
}
/** What came after `from`. Another `turn` = what stood before is different now, so `text` is all of it. */
export interface ArtifactMore {
  turn: number;
  from: number;
  text: string;
}
/** `at` = the version the text was written on. "changed" = somebody saved another one meanwhile. */
export type ArtifactSaved = { state: "saved"; version: number; secrets: number } | { state: "changed"; version: number; by: "claude" | "user" };
/** The place in it that a comment is about. */
export interface ArtifactSpot {
  /** What it is, for the user and for Claude. */
  what: string;
  /** Its text or code. */
  text: string;
}
