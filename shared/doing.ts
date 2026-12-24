// What Claude asks the app to do for the user, and the card about it. For both sides; only types.

/** Something that will really happen, as a line on the card. Nothing in it is ever shortened. */
export interface DoFact {
  label: string;
  text: string;
  /** One below the other, in place of `text`. */
  list?: string[];
  /** To be read letter by letter: a command, an address. */
  exact?: true;
}
export interface DoStep {
  /** "Commit 3 files on fix/limits" */
  words: string;
  /** On the button when it is the only step. */
  yes: string;
  facts: DoFact[];
  /** What the user should think of before. */
  careful: string[];
  state: "next" | "now" | "done" | "failed" | "skipped";
  /** What came out, or why it failed. While it waits: for what. */
  said: string | null;
  /** A page of the app about it. */
  href: string | null;
}
/** `asked` = waits for the user. `gone` = nobody has to answer it any more. */
export type DoState = "asked" | "running" | "done" | "failed" | "refused" | "gone";
/** Payload of the item in the chat. */
export interface DoView {
  id: string;
  threadId: string;
  /** Null = nobody was asked: small things that can be taken back. */
  decisionId: string | null;
  state: DoState;
  steps: DoStep[];
  /** In Claude's words. */
  why: string;
  /** Why it is gone. */
  note: string | null;
  /** Claude knows how it ended. */
  told: boolean;
  /** What Claude wants to do after. */
  then: string | null;
}

/** A chat in a list to find one. */
export interface FoundChat {
  id: string;
  title: string;
  repo: string | null;
  branch: string | null;
  state: string;
  updatedAt: string;
  done: boolean;
  archived: boolean;
}

export interface DoMethods {
  /** Ends what is being carried out or waited for. What is done stays done. */
  "doing.stop": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** Chats by words of their title, repo or branch; last used first. */
  "chats.find": { params: { text: string }; result: { chats: FoundChat[]; more: number } };
}
