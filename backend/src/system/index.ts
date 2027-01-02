// The system this app runs on, picked once at start-up. The rest of the app calls `system.…` and never asks the OS
// itself (system/guard.test.ts). `systemFor` is for tests that look at another system.
import { makeSystem } from "./systems.ts";
import type { System } from "./types.ts";

export type { InstallPlan, InstallWay, Installable, ShellKind, System, SystemId } from "./types.ts";

export const system: System = makeSystem(process.platform);
export const systemFor = (platform: NodeJS.Platform): System => makeSystem(platform);
