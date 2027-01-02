import { MAIN_ACCOUNT } from "../../../shared/accounts.ts";
import { PROVIDERS } from "../../../shared/providers.ts";
import { AppError } from "../lib/errors.ts";
import type { OtherId } from "../providers/others/programs.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import { limitsView, type LimitsDeps } from "./view.ts";

/** Anybody may look. Only the page stops everything or lets it go on: an agent would only have to ask otherwise. */
export function registerLimitMethods(registry: MethodRegistry, deps: LimitsDeps): void {
  const { stops } = deps;
  registry.register("limits.get", (p) => {
    const { threadId, account, again } = fields(p);
    const whose = typeof account === "string" && deps.accounts?.has("claude", account) ? account : stops.accountOf(typeof threadId === "string" ? threadId : null);
    if (again === true) void stops.ask(whose);
    return limitsView(deps, whose);
  });
  registry.register("limits.program", (p) => {
    const { provider, threadId, account, again } = fields(p);
    if (!deps.others || typeof provider !== "string" || provider === "claude" || !Object.hasOwn(PROVIDERS, provider)) throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
    const id = provider as OtherId;
    const whose = typeof account === "string" && deps.accounts?.has(id, account) ? account : (deps.accounts?.of(typeof threadId === "string" ? threadId : null, id) ?? MAIN_ACCOUNT);
    return { account: deps.accounts?.titleOf(id, whose) ?? null, ...deps.others.of(id, whose, again === true) };
  });
  registry.register("limits.chat", (p) => {
    const { threadId } = fields(p);
    return { hold: stops.hold(threadId === null ? null : textOf(threadId, 200)) };
  });
  registry.register("limits.offer", (p) => ({ offer: deps.switcher?.offered(textOf(fields(p).threadId, 200)) ?? null }));
  registry.register("limits.switch", async (p) => {
    const threadId = textOf(fields(p).threadId, 200);
    const who = await deps.switcher?.to(threadId);
    if (!who) throw new AppError("conflict", "No other program has room right now, so this chat still waits for Claude. Turn on another program in Settings, or wait for the reset.");
    await deps.runs.goOnSwitched(threadId, who);
    return { who };
  }, { pageOnly: true });
  registry.register("limits.stopAll", () => {
    stops.stopAll();
    return {};
  }, { pageOnly: true });
  registry.register("limits.letGo", () => {
    stops.letGo();
    return {};
  }, { pageOnly: true });
  registry.register("limits.resume", async (p) => {
    await stops.resume(textOf(fields(p).threadId, 200));
    return {};
  }, { pageOnly: true });
  registry.register("limits.goOn", async (p) => {
    await stops.goOn(textOf(fields(p).threadId, 200));
    return {};
  }, { pageOnly: true });
}
