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
}

export interface ComputerMethods {
  "computer.get": { params: Record<string, never>; result: ComputerView };
  /** New agents start although memory is short, until it was better once. */
  "computer.startAnyway": { params: Record<string, never>; result: Record<string, never> };
}

/** "9.4 GB", as the Finder counts. */
export const gigabytes = (bytes: number): string => `${bytes >= 1e11 ? Math.round(bytes / 1e9) : (bytes / 1e9).toFixed(1).replace(/\.0$/, "")} GB`;

/** A planned message that is due within this time counts as work, so the Mac is still awake for it. */
export const SOON_MINUTES = 30;
