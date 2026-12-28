import { fields, reload, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Plugins, Where } from "./plugins.ts";

export function registerPluginMethods(registry: MethodRegistry, plugins: Plugins, whereOf: (threadId: string) => Where): void {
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
  // It then runs programs on this computer: said yes to where one sees what they are.
  registry.notFromDevice("plugins.turn", (params) => {
    const { id, on } = fields(params);
    return on === true && typeof id === "string" && plugins.hasPrograms(id);
  });
  registry.register("plugins.save", (params) => {
    const { id, values } = fields(params);
    return plugins.save(textOf(id), fields(values));
  });
  registry.register("plugins.run", (params) => {
    const { id, command, text, threadId, run } = fields(params);
    return plugins.command(textOf(id), textOf(command), typeof text === "string" ? text.trim().slice(0, 20_000) : "", threadId === null ? { folder: null } : whereOf(textOf(threadId)), textOf(run));
  });
  registry.register("plugins.stop", (params) => {
    plugins.stop(textOf(fields(params).run));
    return {};
  });
  registry.register("plugins.remove", async (params) => {
    await plugins.remove(textOf(fields(params).id));
    return {};
  });
  // They bring in what agents then follow, so only the user does it.
  registry.onlyPage("plugins.look", "plugins.add", "plugins.addFound", "plugins.renew", "plugins.turn", "plugins.save", "plugins.run", "plugins.stop", "plugins.remove");
}
