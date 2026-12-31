import { sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * The chats that show something of these folders: those that work in one, around one or further inside, and the chats they
 * are parts of. One that has no folder yet shows the repo itself.
 */
export function chatsAt(db: DatabaseSync, folders: Iterable<string>): string[] {
  const rows = db.prepare("SELECT t.id, t.part_of AS top, COALESCE(t.worktree_path, p.root_path) AS path FROM threads t LEFT JOIN projects p ON p.id = t.project_id WHERE t.deleted_at IS NULL").all() as { id: string; top: string | null; path: string | null }[];
  const within = (a: string, b: string) => a === b || a.startsWith(b + sep);
  const all = [...folders];
  return [...new Set(rows.filter(({ path }) => path !== null && all.some((f) => within(path, f) || within(f, path))).flatMap(({ id, top }) => (top === null ? [id] : [id, top])))];
}
