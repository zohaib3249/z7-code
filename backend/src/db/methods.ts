import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Backups } from "./backups.ts";

/** Going back takes away what was said since: only on the page, and only at this computer. */
const HERE = { pageOnly: true, hereOnly: true };

export function registerBackupMethods(registry: MethodRegistry, backups: Backups): void {
  registry.register("backups.get", () => backups.view());
  registry.register("backups.make", async () => (await backups.make(), {}), HERE);
  registry.register("backups.restore", (params) => (backups.restore(textOf(fields(params).name, 100)), {}), HERE);
  registry.register("backups.forget", (params) => {
    const { what } = fields(params);
    if (what !== "next" && what !== "told") throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    backups.forget(what);
    return {};
  }, HERE);
}
