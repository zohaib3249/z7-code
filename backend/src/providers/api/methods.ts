import { fields, reload, textOf } from "../../skills/methods.ts";
import type { MethodRegistry } from "../../ws/methods.ts";
import type { ApiConnections } from "./connections.ts";

const PAGE = { pageOnly: true };
const idOf = (id: unknown) => (id === null ? null : textOf(id));

export function registerApiModelMethods(registry: MethodRegistry, api: ApiConnections): void {
  registry.register("api.list", () => ({ connections: api.list() }), PAGE);
  registry.register("api.models", (params) => api.look(idOf(fields(params).id), fields(params).fields), PAGE);
  registry.register("api.save", (params) => api.save(idOf(fields(params).id), fields(params).fields, fields(params).models), PAGE);
  registry.register("api.test", (params) => api.test(textOf(fields(params).id)), PAGE);
  registry.register("api.turn", (params) => {
    const { id, on } = fields(params);
    if (typeof on !== "boolean") throw reload();
    return api.turn(textOf(id), on);
  }, PAGE);
  registry.register("api.remove", async (params) => {
    await api.remove(textOf(fields(params).id));
    return {};
  }, PAGE);
}
