// This computer: awake or not, battery, network, disk, memory, and what agents do because of it. For both sides.

/** When the app keeps the Mac from going to sleep. */
export type StayAwake = "work" | "always" | "never";

export type NetworkState =
  /** Nothing went wrong, as far as is known. */
  | "ok"
  | "offline"
  /** Only Claude does not answer. */
  | "claude";

export interface ComputerView {
  awake: {
    /** The Mac is kept awake now. */
    on: boolean;
    /** What for: "2 agents work". Null = nothing. */
    why: string | null;
    /** It can't be done here. In plain words. */
    problem: string | null;
    /** Working on with the lid closed: the user wants it and gave the permission. Null = not on this computer. */
    lid: { on: boolean; problem: string | null } | null;
  };
  /** Null = this computer has none, or it can't be told. */
  battery: { percent: number; onPower: boolean; /** Null = can't be told. */ lowPower: boolean | null } | null;
  network: { state: NetworkState; /** Since then. */ since: string | null; /** It is tried again then, because nothing tells when it is back. */ until: string | null };
  /** In bytes. Null = can't be told. */
  disk: { free: number; level: "ok" | "low" | "full" } | null;
  memory: "ok" | "tight" | "short" | null;
  /** So many agents at once for now, and why. Null = as many as in Limits. */
  fewer: { most: number; why: string } | null;
  /** What the app says on every page. Null = nothing to say. */
  line: { text: string; /** "Go on anyway" on this line. */ past: "memory" | null; /** All agents are stopped by it, so chats and Limits say it too. */ holds: boolean } | null;
  /** It runs on Windows, so what the page says is worded for that. Left out on a Mac. */
  windows?: true;
}

/** An app or a background service that runs now. */
export interface ProgramRow {
  id: string;
  name: string;
  /** app = it stands in the Dock. */
  kind: "app" | "background";
  /** Bytes, with its helpers. */
  memory: number;
  /** Percent of the whole processor. */
  cpu: number;
  /** Ports it listens on. */
  ports: number[];
  /** When it started. */
  since: string;
  /** Why it can't be ended here. Null = it can. */
  locked: string | null;
  /** macOS keeps it running, so it is stopped there. */
  service: boolean;
}
export interface ProgramsView {
  programs: ProgramRow[];
  /** Null = what the Mac plays through has its own control. */
  volume: { level: number; muted: boolean } | null;
  /** It runs on Windows. Left out on a Mac. */
  windows?: true;
}
export interface AppRow {
  path: string;
  name: string;
}

/** Something of Z7 Code that runs now, with all it started. */
export interface UsePart {
  /** window = what is seen, app = what works behind it, asking = short questions of the app itself. */
  kind: "window" | "app" | "agent" | "asking" | "programs" | "terminals";
  /** For an agent. */
  chat: { id: string; title: string } | null;
  /** Percent of the whole processor. */
  cpu: number;
  /** Bytes. */
  memory: number;
}
/** What is in use now: of the whole computer, and of that by Z7 Code. */
export interface ComputerUse {
  /** Percent of the whole processor. */
  cpu: { all: number; ours: number };
  /** Bytes, as all below. */
  memory: { total: number; used: number; ours: number };
  /** Null = can't be told. */
  disk: { total: number; used: number; /** Null = not measured yet. */ ours: { copies: number; data: number; measuring: boolean } | null } | null;
  /** The largest first. */
  parts: UsePart[];
}

export interface ComputerMethods {
  "computer.use": { params: Record<string, never>; result: ComputerUse };
  "mac.running": { params: Record<string, never>; result: ProgramsView };
  /** `force` = at once, without letting it save. */
  "mac.end": { params: { id: string; force: boolean }; result: { said: string; gone: boolean } };
  "mac.apps": { params: Record<string, never>; result: AppRow[] };
  "mac.open": { params: { path: string }; result: { said: string } };
  "mac.volume": { params: { level: number; muted: boolean }; result: Record<string, never> };
  "mac.rest": { params: { what: "display" | "sleep" }; result: Record<string, never> };
  /** Works on with the lid closed. macOS asks for the password when it is switched on. */
  "computer.lid": { params: { on: boolean }; result: Record<string, never> };
  "computer.get": { params: Record<string, never>; result: ComputerView };
  /** New agents start although memory is short, until it was better once. */
  "computer.startAnyway": { params: Record<string, never>; result: Record<string, never> };
}

/** "9.4 GB", as the Finder counts. */
export const gigabytes = (bytes: number): string => `${bytes >= 1e11 ? Math.round(bytes / 1e9) : (bytes / 1e9).toFixed(1).replace(/\.0$/, "")} GB`;

/** A planned message that is due within this time counts as work, so the Mac is still awake for it. */
export const SOON_MINUTES = 30;
