// Types only: the frontend reads them through shared/team.ts.
import type { RepoName } from "../../../shared/work.ts";

export interface JiraView {
  /** `signed-out` = Jira no longer takes the token. `unreachable` = it did not answer the last time. */
  state: "none" | "ok" | "signed-out" | "unreachable";
  /** The address, without https://. */
  site: string | null;
  email: string | null;
  /** The name Jira knows the user by. */
  name: string | null;
  checkedAt: string | null;
}

export interface JiraTicket {
  key: string;
  title: string;
  status: string;
  /** "Bug", "Task". */
  type: string | null;
  assignee: string | null;
  /** Jira's own three kinds. */
  phase: "todo" | "doing" | "done";
  labels: string[];
  url: string;
  updatedAt: string;
  assignedToMe: boolean;
  /** The day it is due, "2026-12-22". */
  due: string | null;
  /** Its own text names the user. Only known where the text was asked for. */
  namesMe?: boolean;
}

export interface JiraComment {
  id: string;
  author: string;
  mine: boolean;
  /** Written by a program, not a person. */
  bot: boolean;
  mentionsMe: boolean;
  text: string;
  at: string;
  editedAt: string | null;
}

/** A file on a ticket, as Jira lists it. */
export interface JiraFile {
  id: string;
  name: string;
  type: string;
  size: number;
  at: string;
}

export interface JiraTicketFull extends JiraTicket {
  text: string;
  reporter: string | null;
  /** Missing in what was kept by an older version. */
  files?: JiraFile[];
}

/** A board of the team. */
export interface JiraBoard {
  id: number;
  name: string;
  project: string | null;
}
/** With the numbers of the user's own tickets on it. Null = not looked yet. */
export type BoardPlace = JiraBoard & { mine: string[] | null };
/** A state a ticket can go to next. */
export interface JiraStep {
  id: string;
  name: string;
}

/** A chat that works on a ticket. */
export interface TicketChat {
  threadId: string;
  title: string;
  /** Its repo. */
  repo: string;
  updatedAt: string;
}
/** The ticket a chat is about. */
export interface TicketLink {
  key: string;
  title: string;
  status: string;
  phase: JiraTicket["phase"];
  url: string;
  /** Taken over from the chat that gave this one its part of the work. */
  from: "chat" | "parent";
  /** When it was connected. */
  at: string;
  /** What agents got of it. Null = not read yet. */
  comments: number | null;
  files: number | null;
}
export interface BoardView {
  /** Of everyone. */
  tickets: JiraTicket[];
  /** There are more than are shown. */
  more: boolean;
  readAt: string;
}
export interface TicketView {
  ticket: JiraTicketFull;
  comments: JiraComment[];
  steps: JiraStep[];
  chats: TicketChat[];
  /** Where a chat about it most likely belongs. Null = the user has to say. */
  repo: RepoName | null;
}
