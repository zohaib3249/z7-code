/** What the app with the window (desktop/src/main.ts) and the backend it starts tell each other. */
export type ToDesktop = { ready: number } | { problem: string } | { atWork: number };
export type FromDesktop = "atWork?" | "stop";

/** Inside of Windows the two only have the backend's input and output: one message is one line, and this is before those of the backend. */
export const LINE = "Z7-APP ";
