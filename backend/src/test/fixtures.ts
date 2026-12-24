import { openDb } from "../db.ts";
import { createChatBus } from "../chats/bus.ts";
import { ChatStore, type NewThread } from "../chats/store.ts";
import { StreamBuffer } from "../chats/streamBuffer.ts";
import type { ChatEvent, Project, Thread } from "../chats/types.ts";

/** In-memory DB + bus + store, plus every event the bus emitted. */
export function newStore() {
  const db = openDb(":memory:");
  const bus = createChatBus();
  const store = new ChatStore(db, bus);
  const seen: ChatEvent[] = [];
  bus.on("event", (e) => seen.push(e));
  return { db, bus, store, stream: new StreamBuffer(store, bus), seen };
}

let n = 0;
export function seedProject(store: ChatStore): Project {
  n += 1;
  return store.createProject({ title: `Project ${n}`, rootPath: `/tmp/z7-test-repo-${n}` });
}

export function seedThread(store: ChatStore, patch: Partial<NewThread> = {}): Thread {
  const projectId = patch.projectId ?? seedProject(store).id;
  return store.createThread({ model: "claude-sonnet-4-5", runtimeMode: "full-access", workspaceKind: "new", ...patch, projectId });
}
