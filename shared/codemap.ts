/** A folder the map of a chat can show: each worktree has its own. */
export interface CodeMapPlace {
  path: string;
  repo: string;
  branch: string | null;
  /** This chat works in it. */
  here: boolean;
  /** The user's own folder of the repo, not a copy. */
  main: boolean;
  /** Titles of the chats that work in it, when it is not this one. */
  chats: string[];
  /** The chat, or its part, that works here: its files can be opened. */
  threadId: string | null;
  /** The folder the user connected it with. */
  linked: string | null;
  /** All it is read together with: that one, and where else this chat works. */
  together: string[];
}

/** A folder this code can be connected with. */
export interface CodeLinkChoice {
  path: string;
  repo: string;
  branch: string | null;
}

/** Something in the code that has a name. It is found again by its file, name and line. */
export interface CodePart {
  file: string;
  line: number;
  end: number;
  /** With its class: "Orders.save". */
  name: string;
  kind: string;
  sign: string;
  doc: string;
}
export interface CodeUser {
  file: string;
  lines: number[];
  /** What it is used in. Null = at the top of the file. */
  by: CodePart | null;
  how: "calls" | "shows" | "extends" | "names" | "asks";
  /** False = it has this name, and what it is called on is not known. */
  sure: boolean;
}
export interface CodeNews {
  path: string;
  kind: "new" | "changed" | "moved" | "gone";
  was: string | null;
  at: string;
  added: string[];
  changed: string[];
  gone: string[];
}
export interface CodeMapView {
  path: string;
  at: string | null;
  symbols: number;
  languages: { name: string; files: number }[];
  madeWith: string[];
  starts: string[];
  files: { path: string; lines: number; parts: number }[];
  /** Which file uses which, by their place in `files`: the first one imports the second. */
  links: [number, number][];
  /** What answers under an address: APIs, and pages the user sees. */
  apis: CodeApi[];
  /** Which file asks which one over the network, by their place in `files`. */
  asks: [number, number][];
  /** What the parts are for: "Database models" and how many. */
  groups: { name: string; count: number }[];
  mostUsed: (CodePart & { files: number })[];
  news: CodeNews[];
}
export interface CodeApi {
  /** "GET", "GET|POST", or "" where any is taken. */
  verb: string;
  /** All of it, with the prefixes of the routers it hangs on: "/api/users/{id}". */
  path: string;
  page: boolean;
  /** Who answers: a function or class. */
  answer: string;
  file: string;
  line: number;
  /** How it is asked for with codemap.part. Null = the file itself answers. */
  name: string | null;
  /** So many places ask for it. */
  users: number;
}
/** What one API takes and gives, or what a page asks for. */
export interface CodeApiView {
  /** One for each verb. */
  data: { verb: string; query: string; takes: string; gives: string[]; /** Fields no code that asks reads. */ nobody: string[]; /** …and those only read on other pages. */ elsewhere: string[] }[];
  /** Who asks for it. `repo` = null when it is in this folder. */
  users: { repo: string | null; file: string; line: number; name: string | null }[];
  /** The addresses of the pages that need it. */
  pages: string[];
  /** Of a page: the APIs it asks for. */
  asks: { repo: string | null; verb: string; path: string; by: string }[];
  /** …and addresses no code here answers. */
  unknown: string[];
}
export interface CodeFileView {
  doc: string;
  /** `deep` = inside of the one before it. */
  parts: (CodePart & { deep: number })[];
  uses: string[];
  usedBy: string[];
}

export interface CodeMapMethods {
  /** Where the chat works comes first, then all other worktrees of its repos. */
  "codemap.places": { params: { threadId: string }; result: { on: boolean; places: CodeMapPlace[]; choices: CodeLinkChoice[] } };
  /** Its pages and APIs are read together with those of another folder. Null = with none. */
  "codemap.link": { params: { threadId: string; path: string; to: string | null }; result: Record<string, never> };
  "codemap.api": { params: { threadId: string; path: string; verb: string; address: string; file: string; line: number }; result: CodeApiView };
  /** Fields that are given back and read by nobody, by API: their place in `apis`. */
  "codemap.unread": { params: { threadId: string; path: string }; result: { apis: { api: number; fields: string[] }[] } };
  /** Everything in it is read anew. */
  "codemap.again": { params: { threadId: string; path: string }; result: Record<string, never> };
  /** One repo as a picture, as its files are now. */
  "codemap.get": { params: { threadId: string; path: string }; result: CodeMapView };
  "codemap.file": { params: { threadId: string; path: string; file: string }; result: CodeFileView };
  "codemap.part": { params: { threadId: string; path: string; file: string; name: string; line: number }; result: { part: CodePart; code: string; users: CodeUser[]; uses: CodePart[] } };
  "codemap.group": { params: { threadId: string; path: string; name: string }; result: { parts: CodePart[] } };
  "codemap.find": { params: { threadId: string; path: string; words: string }; result: { parts: CodePart[] } };
}
