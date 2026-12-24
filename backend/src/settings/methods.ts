import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { SettingsStore } from "./store.ts";
import type { Settings } from "./types.ts";

export function registerSettingsMethods(registry: MethodRegistry, settings: SettingsStore): void {
  registry.register("settings.get", () => settings.view());
  registry.register("settings.update", (params) => {
    const { patch, make } = (params ?? {}) as Record<string, unknown>;
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    return settings.update(patch as Partial<Settings>, make === true);
  });
}
