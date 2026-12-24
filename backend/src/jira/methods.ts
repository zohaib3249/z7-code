import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Jira } from "./jira.ts";

export function registerJiraMethods(registry: MethodRegistry, jira: Jira): void {
  registry.register("jira.get", () => jira.view());
  registry.register("jira.connect", (params) => {
    const { site, email, token } = fields(params);
    return jira.connect({ site: textOf(site), email: textOf(email), token: textOf(token, 2_000) });
  });
  registry.register("jira.disconnect", () => jira.disconnect());
  registry.register("jira.check", async () => {
    await jira.check();
    return jira.view();
  });
}
