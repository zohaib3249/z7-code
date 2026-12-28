import { AppError } from "../lib/errors.ts";
import { listFolders, openProject } from "../lib/folders.ts";
import { CLAUDE_MODELS } from "../providers/claude/models.ts";
import type { RuntimeMode } from "../providers/types.ts";
import { repoSettingsView } from "../tools/repoSettings.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { ChatStore } from "./store.ts";

const RELOAD_MESSAGE = "The page sent something the server could not read. Reload the page and try again.";
const MODES: readonly RuntimeMode[] = ["approval-required", "auto-accept-edits"];

function fields(params: unknown): Record<string, unknown> {
  return (params ?? {}) as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new AppError("bad_request", RELOAD_MESSAGE);
  return value;
}

/** Repos and chats: what the page can ask besides sending messages. */
export function registerChatMethods(registry: MethodRegistry, store: ChatStore): void {
  const project = (id: unknown) => {
    const found = store.getProject(text(id));
    if (!found) throw new AppError("not_found", "This repo is no longer in the list. Reload the page to see the current list.");
    return found;
  };

  registry.register("models.list", () => CLAUDE_MODELS.map(({ id, label, efforts, context }) => ({ id, label, provider: "claude" as const, efforts, context })));
  registry.register("chats.search", (params) => {
    const { text: words } = fields(params);
    return { hits: typeof words === "string" ? store.searchMessages(words.slice(0, 200)) : [] };
  });
  registry.register("folders.list", (params) => {
    const { path } = fields(params);
    return listFolders(typeof path === "string" ? path : null);
  });
  registry.register("project.open", (params) => openProject(store, text(fields(params).path)));
  registry.register("project.settings", (params) => repoSettingsView(project(fields(params).projectId)));
  registry.register("project.useSettings", (params) => {
    const { projectId, use, hash } = fields(params);
    const p = project(projectId);
    if (typeof use !== "boolean") throw new AppError("bad_request", RELOAD_MESSAGE);
    const now = repoSettingsView(p);
    // The user says yes to what they saw, not to what it became meanwhile.
    if (use && now.hash !== hash) throw new AppError("conflict", "These files changed while you were looking. Check the list again, then decide.");
    return repoSettingsView(store.setRepoSettings(p.id, use ? "on" : "off", use ? now.hash : null));
  });
}
