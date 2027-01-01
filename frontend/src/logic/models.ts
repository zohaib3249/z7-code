import type { ChatMode } from "../../../shared/work.ts";
import { MODE_NAMES } from "../../../shared/modes.ts";
import { bareModel, type ModelOption, type ProviderId, providerOf, PROVIDERS, type ProviderView, whoAnswers } from "../../../shared/providers.ts";

/** Every word is somewhere in its name. What the user hid is left out, unless it is the one in use. */
export function offered(models: readonly ModelOption[], query: string, now?: string): readonly ModelOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => (!m.hidden || m.id === now) && words.every((w) => `${m.label} ${m.id}`.toLowerCase().includes(w)));
}

/** "Opus (latest)" is "Opus" where there is little room. One that is not in the list any more keeps its own name. */
export const modelName = (model: ModelOption | undefined, id: string): string => model?.label.replace(/ \(latest\)$/, "") ?? (providerOf(id) === "api" ? whoAnswers(id) : bareModel(id));

/** "Claude · Opus": who does it, and with which model. */
export function modelWords(providers: readonly ProviderView[], id: string): string {
  // What Claude Code counts with has the day of the model behind it, or how much it can have in view.
  const bare = id.replace(/\[1m\]$/, "");
  const at = providers.find((p) => p.id === providerOf(id))?.models;
  const name = modelName(at?.find((m) => m.id === bare) ?? at?.find((m) => bare.startsWith(`${m.id}-20`)), bare);
  return providerOf(id) === "api" ? name : `${PROVIDERS[providerOf(id)]} · ${name}`;
}

/** What was picked for the last model, when this one can do it too. */
export const bestEffort = (model: ModelOption, effort: string | null): string | null => (effort !== null && model.efforts.includes(effort) ? effort : null);

/** What answers when nobody picked one: the agent's own where that can work, else the first of Claude. */
export function usualModel(providers: readonly ProviderView[], agents: string | null | undefined, mode: ChatMode): string {
  const of = agents == null ? undefined : providers.find((p) => p.id === providerOf(agents));
  if (agents != null && (providerOf(agents) === "claude" || (of?.on && of.models.some((m) => m.id === agents) && of.modes?.includes(mode) !== false))) return agents;
  return providers.find((p) => p.id === "claude")?.models[0]?.id ?? "opus";
}

/** What an agent can be given, by name. The ones of other programs say whose they are. `now` = the one it has, also when it is gone. */
export function modelChoices(providers: readonly ProviderView[], now: string | null): { value: string; label: string }[] {
  const all = providers.filter((p) => p.on).flatMap((p) => p.models.filter((m) => !m.hidden || m.id === now).map((m) => ({ value: m.id, label: p.id === "claude" ? m.label : modelWords(providers, m.id) })));
  if (now === null || all.some((o) => o.value === now)) return all;
  const of = providers.find((p) => p.id === providerOf(now));
  return [...all, { value: now, label: `${modelWords(providers, now)}${of === undefined || of.state === "looking" ? "" : " (can’t be used now)"}` }];
}

/** The program a model belongs to. `modes` undefined = not known yet. */
export const programOf = (providers: readonly ProviderView[], model: string): { id: ProviderId; modes: readonly ChatMode[] | undefined } => ({ id: providerOf(model), modes: providers.find((p) => p.id === providerOf(model))?.modes });

/** The models of a program can't be picked for this way of working, and why. `instead` = they can, and the chat then goes on in this way of working. */
export interface Held {
  why: string;
  instead?: ChatMode;
}
/** Every program that takes the app's tools works in every way; Detail shows its plan with one of them. */
export const heldFor = (program: Pick<ProviderView, "id" | "modes">, mode: ChatMode | null): Held | null =>
  mode === null || program.modes === undefined || program.modes.includes(mode) ? null : { why: `${PROVIDERS[program.id]} can't use the app's tools, so it can't show a plan in ${MODE_NAMES[mode]}. Pick a model here and this chat goes on in ${MODE_NAMES.investigate}, which changes no files either.`, instead: "investigate" };
