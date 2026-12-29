import { AppError } from "../../lib/errors.ts";
import { fields, reload, textOf } from "../../skills/methods.ts";
import { toolsIn } from "../../plugins/mcpText.ts";
import type { MethodRegistry } from "../../ws/methods.ts";
import type { ToolServers } from "./servers.ts";

export function registerToolServerMethods(registry: MethodRegistry, servers: ToolServers): void {
  registry.register("tools.list", async () => ({ ...servers.list(), needs: await servers.needs() }));
  // What was pasted, as fields to look at. Nothing is kept.
  registry.register("tools.read", (params) => {
    const tools = toolsIn(textOf(fields(params).text, 50_000));
    if (tools.length === 0) throw new AppError("bad_request", "No MCP server could be read from this. Paste the whole part from its instructions, with the outer brackets, the full command, or its web address. Or fill it in by hand.");
    return { tools };
  });
  registry.onlyPage("tools.read");
  registry.register("tools.save", (params) => {
    const { id, fields: given } = fields(params);
    return servers.save(id === null ? null : textOf(id), given);
  });
  registry.register("tools.turn", async (params) => {
    const { id, on } = fields(params);
    if (typeof on !== "boolean") throw reload();
    const missing = on ? await servers.missing(textOf(id)) : [];
    if (missing.length > 0) throw new AppError("conflict", `Fill in ${missing.join(" and ")} first, in Settings under MCP servers.`);
    return servers.turn(textOf(id), on);
  });
  registry.register("tools.test", (params) => servers.test(textOf(fields(params).id)));
  registry.register("tools.calls", (params) => servers.calls(textOf(fields(params).id)));
  registry.onlyPage("tools.calls");
  registry.register("tools.remove", async (params) => {
    await servers.remove(textOf(fields(params).id));
    return {};
  });
}
