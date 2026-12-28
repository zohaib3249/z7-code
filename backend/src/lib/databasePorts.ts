/**
 * Ports on this computer that a database behind Kubernetes can be opened at, for the user's own programs. No agent gets
 * to any of them (see `lock.ts`): what goes in there is not held to "read only" or "ask before each change".
 */
export const DATABASE_PORTS: readonly number[] = Array.from({ length: 20 }, (_, i) => 25_432 + i);
/** The same for a port of a server that is opened here (servers/tunnels.ts). */
export const SERVER_PORTS: readonly number[] = Array.from({ length: 20 }, (_, i) => 25_452 + i);
