import type { Attachment, BranchList, BranchRow, ChatFrom, ChatMode, ChatStart } from "../../../shared/protocol.ts";
import type { AutoStop } from "../../../shared/auto.ts";
import { MODE_NAMES, modeNow } from "../../../shared/modes.ts";
import { branchProblem, typedBranch } from "../../../shared/branchName.ts";
import { takeOutSecrets } from "../../../shared/secrets.ts";
import { plainError } from "./errors.ts";

const ABOUT: Record<ChatMode, string> = {
  auto: "It picks the way: talk it through, look it up, plan, fix or build. A change goes all the way: tests, review, pull request, checks.",
  brainstorm: "You think it through together. It looks first, then asks one thing at a time. No files change.",
  plan: "It works out every change in detail: how it works now, how it will work, the code and the tests. No files change until you start it.",
  investigate: "It finds something out and shows where it stands in the code. No files change.",
  debug: "Something is broken. It finds the cause and proves it, then fixes it with a test.",
};
export const MODES: readonly { id: ChatMode; label: string; about: string }[] = (Object.keys(MODE_NAMES) as ChatMode[]).map((id) => ({ id, label: MODE_NAMES[id], about: ABOUT[id] }));

export const MAX_FILES = 10;

/** Sends one file to the server; rejects with words for the user. */
export type Upload = (file: File) => Promise<Attachment>;

export interface DraftState {
  text: string;
  /** Null = what the settings say. */
  mode: ChatMode | null;
  /** Null = the first one. */
  agent: string | null;
  /** Null = the one of the agent, or the usual one. */
  model: string | null;
  effort: string | null;
  from: ChatFrom;
  /** On Auto: when it waits for the user. */
  stop: AutoStop;
  /** Number of the Jira ticket it is about. */
  ticket: string | null;
  files: Attachment[];
  /** Names of files on their way. */
  adding: string[];
  sending: boolean;
  error: string | null;
}

interface Saved {
  text: string;
  mode: ChatMode | null;
  agent: string | null;
  model?: string | null;
  effort?: string | null;
  from: ChatFrom;
  ticket?: string | null;
  stop?: AutoStop;
  files: Attachment[];
  attempt: { key: string; commandId: string; had?: Had } | null;
  /** It is also kept for after the app was closed. */
  lasts?: boolean;
}

/** What the chat had before a message was sent: those with the same words, and the position of the newest of all. Older ones may only come in later. */
export interface Had {
  ids: string[];
  after: number;
}

const EMPTY: DraftState = { text: "", mode: null, agent: null, model: null, effort: null, from: { here: true }, stop: "needed", ticket: null, files: [], adding: [], sending: false, error: null };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** Kept until it is sent, also when the app is closed. */
export interface LastingStore {
  getItem(key: string): string | null;
  /** False = it could not be kept. */
  setItem(key: string, text: string): boolean;
  removeItem(key: string): void;
}
/** Everybody who opens the app on this device could read it there for a long time. */
const mayLast = (text: string) => takeOutSecrets(text).count === 0;

/** What is written and not sent, for a chat or one that is not there yet. Survives a look at another page, a reload, and with `lasting` closing the app. */
export class ChatDraft {
  private state: DraftState = EMPTY;
  private attempt: Saved["attempt"] = null;
  private readonly listeners = new Set<() => void>();
  private readonly key: string;
  private readonly storage: Store;
  private readonly upload: Upload;
  private readonly newId: () => string;
  private readonly lasting: LastingStore | null;

  /** `about` = the repo it is for. */
  constructor(about: string, upload: Upload, storage: Store, newId: () => string = () => crypto.randomUUID(), lasting: LastingStore | null = null) {
    this.key = `new:${about}`;
    this.upload = upload;
    this.storage = storage;
    this.newId = newId;
    this.lasting = lasting;
    this.read();
  }

  private read(): void {
    try {
      const last = this.lasting?.getItem(this.key) ?? null;
      const saved = JSON.parse(last ?? this.storage.getItem(this.key) ?? "null") as Saved | null;
      if (saved) {
        const { attempt, lasts, ...found } = saved;
        // It was sent or emptied in another window meanwhile.
        const gone = lasts === true && last === null && this.lasting !== null;
        const rest = gone ? { ...found, text: "", files: [], ticket: null } : found;
        // Kept from when every chat got a copy, and nothing is written yet.
        const old = rest.text === "" && rest.files.length === 0 && sameFrom(rest.from, { new: null });
        this.state = { ...EMPTY, ...rest, mode: modeNow(rest.mode), ...(old ? { from: EMPTY.from } : {}) };
        this.attempt = gone ? null : attempt;
      }
    } catch (err) {
      console.error("could not read the saved draft", err);
    }
  }

  getState = (): DraftState => this.state;

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Another window of the app wrote to the storage: what is written is the same everywhere. */
  heard(key: string | null): void {
    if (key !== this.key || this.state.sending || this.state.adding.length > 0) return;
    this.read();
    this.tell();
  }

  /** `same` = the messages like this one that are here now. With a new one among them it arrived, only the answer to that got lost with the page. */
  arrived(same: readonly { id: string; position: number }[]): void {
    const had = this.attempt?.had;
    if (!this.state.sending && had && same.some((m) => m.position > had.after && !had.ids.includes(m.id))) this.clear();
  }

  change(patch: Partial<Pick<DraftState, "text" | "mode" | "agent" | "model" | "effort" | "from" | "stop" | "ticket">>): void {
    if (!this.state.sending) this.set({ ...patch, error: null });
  }

  async add(files: readonly File[]): Promise<void> {
    if (this.state.sending || files.length === 0) return;
    const room = MAX_FILES - this.state.files.length - this.state.adding.length;
    this.set({ error: files.length > room ? `Add at most ${MAX_FILES} files to one message.` : null });
    await Promise.all(
      files.slice(0, Math.max(0, room)).map(async (file) => {
        this.set({ adding: [...this.state.adding, file.name] });
        const done = () => {
          const at = this.state.adding.indexOf(file.name);
          return this.state.adding.filter((_, i) => i !== at);
        };
        try {
          const added = await this.upload(file);
          this.set({ adding: done(), files: [...this.state.files, added] });
        } catch (err) {
          this.set({ adding: done(), error: plainError(err) });
        }
      }),
    );
  }

  /** Files that are on the server already: from a meeting or from Slack. */
  take(files: readonly Attachment[]): void {
    if (this.state.sending) return;
    const room = MAX_FILES - this.state.files.length - this.state.adding.length;
    this.set({ files: [...this.state.files, ...files.slice(0, Math.max(0, room))], error: files.length > room ? `Add at most ${MAX_FILES} files to one message.` : null });
  }

  remove(id: string): void {
    if (!this.state.sending) this.set({ files: this.state.files.filter((f) => f.id !== id), error: null });
  }

  /** Take on what was written somewhere else. What is written here already stays below it. */
  putBack({ text, files, mode, agent, from, ticket = null }: Pick<DraftState, "text" | "mode" | "agent" | "from" | "files"> & { ticket?: string | null }): void {
    if (text.trim() === "" && files.length === 0 && ticket === null) return;
    const mine = this.state;
    const all = [...files, ...mine.files.filter((f) => !files.some((x) => x.id === f.id))];
    this.set({ text: [text, mine.text].filter((t) => t.trim() !== "").join("\n\n"), files: all.slice(0, MAX_FILES), mode, agent, from, ticket: ticket ?? mine.ticket, error: null });
  }

  clear(): void {
    this.attempt = null;
    this.set(EMPTY);
  }

  /** Something to send, and nothing on its way. `more` = something else goes along. */
  isReady(more = false): boolean {
    const { text, files, ticket, adding, sending } = this.state;
    return !sending && adding.length === 0 && (more || ticket !== null || text.trim() !== "" || files.length > 0);
  }

  /** `defaults` fill in what the user did not pick. The same draft sent again is the same message. `along` = ids of what else goes with it. */
  async send({ account = null, ...defaults }: { mode: ChatMode; agent: string | null; /** Of the model's program. Null = the usual one. */ account?: string | null }, start: (chat: ChatStart) => Promise<void>, along: readonly string[] = [], had?: Had): Promise<void> {
    if (!this.isReady(along.length > 0)) return;
    const { text, mode, agent, model, effort, from, stop, ticket, files } = this.state;
    const chat = { mode: mode ?? defaults.mode, agent: agent ?? defaults.agent, from, text, attachments: files.map((f) => f.id), ...(ticket === null ? {} : { ticket }), ...(model === null ? {} : { model, effort }), ...(account === null ? {} : { account }), ...(stop === "needed" || (mode ?? defaults.mode) !== "auto" ? {} : { stop }) };
    const key = JSON.stringify(along.length === 0 ? chat : [chat, along]);
    if (this.attempt?.key !== key) this.attempt = { key, commandId: this.newId(), ...(had === undefined ? {} : { had }) };
    this.set({ sending: true, error: null });
    try {
      await start({ commandId: this.attempt.commandId, ...chat });
      this.attempt = null;
      this.set({ ...EMPTY, mode, agent, model, effort, stop });
    } catch (err) {
      this.set({ sending: false, error: plainError(err) });
    }
  }

  private set(patch: Partial<DraftState>): void {
    this.state = { ...this.state, ...patch };
    try {
      const { text, mode, agent, model, effort, from, stop, ticket, files } = this.state;
      const saved: Saved = { text, mode, agent, model, effort, from, stop, ticket, files, attempt: this.attempt };
      const written = text.trim() !== "" || files.length > 0 || ticket !== null;
      const lasts = written && mayLast(text) && this.lasting?.setItem(this.key, JSON.stringify(saved)) === true;
      if (!lasts) this.lasting?.removeItem(this.key);
      this.storage.setItem(this.key, JSON.stringify({ ...saved, lasts } satisfies Saved));
    } catch (err) {
      console.error("could not save the draft", err); // it is still on screen
    }
    this.tell();
  }
  private tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** What is written goes along to another place. The branch stays: it is one of the old place. */
export function moveDraft(draft: ChatDraft, other: ChatDraft): void {
  if (draft === other || !draft.isReady()) return;
  const { text, files, ticket, model, effort } = draft.getState();
  const { mode, agent, from } = other.getState();
  other.putBack({ text, files, ticket, mode, agent, from });
  if (model !== null) other.change({ model, effort });
  draft.clear();
}

export interface BranchChoice {
  key: string;
  title: string;
  about: string;
  from: ChatFrom;
  picked: boolean;
}

export function sameFrom(a: ChatFrom, b: ChatFrom): boolean {
  if ("here" in a || "here" in b) return "here" in a && "here" in b;
  return "branch" in a ? "branch" in b && a.branch === b.branch : !("branch" in b) && a.new === b.new && (a.base ?? null) === (b.base ?? null);
}

/** The folder the user has open themselves. */
function ownChoice({ own, unsaved }: BranchList): Omit<BranchChoice, "picked"> {
  const base = { key: "here", from: { here: true } } as const;
  if (own === null) return { ...base, title: "In the repo's own folder", about: "It is cloned when you start. No second copy" };
  // It works on what is checked out there, main too; said here, because everywhere else it never does.
  const on = own.branch === null ? "" : `, on the branch that is checked out there: ${own.branch}`;
  const more = own.chats > 0 ? `. ${own.chats === 1 ? "1 chat works" : `${own.chats} chats work`} here too; they take turns` : unsaved ? ". What you have not committed stays as it is" : "";
  return { ...base, title: "In your folder", about: `${own.folder}${on}${more}` };
}

/** The rows under "Branch". `typed` = what is in the search field. `problem` = why the typed name can't be a new branch. */
export function branchChoices(list: BranchList, typed: string, from: ChatFrom, shown: number): { choices: BranchChoice[]; more: number; problem: string | null } {
  const name = typedBranch(typed);
  const out: Omit<BranchChoice, "picked">[] = [];
  const fresh = { key: "new", title: `New branch from ${list.main}`, about: `In a separate copy, so ${list.main ?? "your folder"} stays clean. It gets a name by itself`, from: { new: null } } as const;
  const named = (n: string) => ({ key: "typed", title: `New branch ${n}`, about: `Starts from ${list.main}`, from: { new: n } }) as const;
  let problem: string | null = null;
  if (name === "") {
    out.push(ownChoice(list), fresh);
    if ("new" in from && from.new !== null) out.push(named(from.new));
  } else {
    const exists = name.toLowerCase() === list.main?.toLowerCase() || list.rows.some((r) => r.name.toLowerCase() === name.toLowerCase());
    problem = name.toLowerCase() === list.main?.toLowerCase() ? `A chat with its own copy can’t be on ${list.main}, so that ${list.main} stays clean. Type another name, and it starts from ${list.main}.` : exists ? null : branchProblem(name);
    if (!exists && problem === null) out.push(named(name));
  }
  const rows = list.rows.slice(0, shown);
  // The one that is picked stays in sight.
  const picked = "branch" in from ? from.branch : "new" in from ? (from.base ?? null) : null;
  if (name === "" && picked !== null && !rows.some((r) => r.name === picked)) {
    rows.unshift(list.rows.find((r) => r.name === picked) ?? { name: picked, where: "branch" in from ? "here" : "folder", chats: 0 });
  }
  for (const r of rows) out.push(rowChoice(r, "branch" in from && from.branch === r.name));
  return { choices: out.map((c) => ({ ...c, picked: sameFrom(c.from, from) })), more: Math.max(0, list.rows.length - shown) + list.more, problem };
}

function rowChoice(r: BranchRow, picked: boolean): Omit<BranchChoice, "picked"> {
  const base = { key: `b:${r.name}`, title: r.name, from: { branch: r.name } };
  switch (r.where) {
    case "open":
      if (r.chats === 0) return { ...base, about: "Has a separate copy here from an earlier chat" };
      return { ...base, about: `Already open here with ${r.chats} ${r.chats === 1 ? "chat" : "chats"}${picked ? ". Yours joins it in the same files" : ""}` };
    case "folder":
      return { ...base, about: "Open in a folder of yours. A new branch starts from it", from: { new: null, base: r.name } };
    case "here":
      return { ...base, about: "On this computer. A separate copy is made when you start" };
    default:
      return { ...base, about: "On GitHub. A separate copy is made when you start" };
  }
}
