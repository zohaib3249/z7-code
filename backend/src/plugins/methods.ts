import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Plugins } from "./plugins.ts";

export function registerPluginMethods(registry: MethodRegistry, plugins: Plugins): void {
  registry.register("plugins.list", () => plugins.list());
  registry.register("plugins.look", (params) => plugins.look(textOf(fields(params).text, 50_000)));
  registry.register("plugins.add", (params) => {
    const { look, keys } = fields(params);
    if (!Array.isArray(keys) || keys.length > 500 || keys.some((k) => typeof k !== "string")) throw reload();
    return plugins.add(textOf(look), keys as string[]);
  });
  registry.register("plugins.addFound", (params) => plugins.addFound(textOf(fields(params).key)));
  registry.register("plugins.renew", (params) => plugins.renew(textOf(fields(params).id)));
  registry.register("plugins.turn", (params) => {
    const { id, on } = fields(params);
    if (typeof on !== "boolean") throw reload();
    return plugins.turn(textOf(id), on);
  });
  registry.register("plugins.remove", async (params) => {
    await plugins.remove(textOf(fields(params).id));
    return {};
  });
  // They bring in what agents then follow, so only the user does it.
  registry.onlyPage("plugins.look", "plugins.add", "plugins.addFound", "plugins.renew", "plugins.turn", "plugins.remove");
}
