// Types only: the frontend reads them through shared/team.ts.

export interface SlackView {
  /** `none` = not connected. */
  state: "none" | "ok" | "signed-out" | "unreachable";
  /** The workspace. */
  team: string | null;
  name: string | null;
  /** Rights the token does not have, by Slack's own names. */
  missing: string[];
  checkedAt: string | null;
}

export interface SlackChannel {
  id: string;
  /** "#backend", or the names of the people. */
  name: string;
  kind: "channel" | "private" | "person" | "group";
}

export interface SlackFound {
  /** To the message. */
  link: string;
  channel: string;
  who: string;
  at: string;
  text: string;
}

/** What to read: a message or thread by its link, or a stretch of a channel (ISO times). */
export type SlackWhat = { link: string } | { channel: string; since: string; until: string | null };
