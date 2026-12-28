import type { MethodName } from "../../../shared/protocol.ts";
import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Devices } from "./devices.ts";

const HERE = { pageOnly: true, hereOnly: true } as const;

/**
 * Not for a device, though it may do all else the user can: what would outlast its removal or gives agents more, and
 * what needs the screen of this computer. See "Phone and other devices" in docs/design.md.
 */
const ONLY_HERE: MethodName[] = [
  "accounts.add", "accounts.bringOver", "accounts.putBack", "accounts.remove", "providers.setUp",
  "api.save", "api.remove",
  "jira.connect", "jira.disconnect", "slack.connect", "slack.disconnect", "google.start", "google.disconnect",
  "tools.save", "tools.remove", "plugins.add", "plugins.addFound", "plugins.renew", "plugins.save", "plugins.remove",
  "guardrails.save", "guardrails.remove",
];

export function registerDeviceMethods(registry: MethodRegistry, devices: Devices): void {
  registry.register("devices.get", () => devices.view(), HERE);
  registry.register("devices.turn", async (params) => {
    const { on } = params as { on: unknown };
    if (typeof on !== "boolean") throw new AppError("bad_request", "Say if devices are let in or not.");
    await devices.turn(on);
    return {};
  }, HERE);
  registry.register("devices.leave", async () => (await devices.leave(), {}), HERE);
  registry.register("devices.invite", () => (devices.invite(), {}), HERE);
  registry.register("devices.uninvite", () => (devices.uninvite(), {}), HERE);
  registry.register("devices.answer", (params) => {
    const { id, yes } = params as { id: unknown; yes: unknown };
    devices.answer(String(id), yes === true);
    return {};
  }, HERE);
  registry.register("devices.rename", (params) => {
    const { id, name } = params as { id: unknown; name: unknown };
    devices.rename(String(id), String(name ?? ""));
    return {};
  }, HERE);
  registry.register("devices.remove", (params) => (devices.remove(String((params as { id: unknown }).id)), {}), HERE);
  registry.onlyHere(...ONLY_HERE);
}
