import type { ChatMode } from "../../../shared/work.ts";
import { MODE_NAMES } from "../../../shared/modes.ts";
import { bareModel, type ModelOption, type ProviderId, providerOf, type ProviderView, whoAnswers } from "../../../shared/providers.ts";

/** Every word is somewhere in its name. What the user hid is left out, unless it is the one in use. */
export function offered(models: readonly ModelOption[], query: string, now?: string): readonly ModelOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => (!m.hidden || m.id === now) && words.every((w) => `${m.label} ${m.id}`.toLowerCase().includes(w)));
}

/** "Opus (latest)" is "Opus" where there is little room. One that is not in the list any more keeps its own name. */
export const modelName = (model: ModelOption | undefined, id: string): string => model?.label.replace(/ \(latest\)$/, "") ?? (providerOf(id) === "api" ? whoAnswers(id) : bareModel(id));

/** What was picked for the last model, when this one can do it too. */
export const bestEffort = (model: ModelOption, effort: string | null): string | null => (effort !== null && model.efforts.includes(effort) ? effort : null);

/** What answers when nobody picked one: the agent's own, else the first of Claude. */
export const usualModel = (providers: readonly ProviderView[], agents: string | null | undefined): string => agents ?? providers.find((p) => p.id === "claude")?.models[0]?.id ?? "opus";

/** The program a model belongs to. `modes` undefined = not known yet. */
export const programOf = (providers: readonly ProviderView[], model: string): { id: ProviderId; modes: readonly ChatMode[] | undefined } => ({ id: providerOf(model), modes: providers.find((p) => p.id === providerOf(model))?.modes });

/** The models of the others can't be picked, and why. `instead` = they can, and the chat then goes on in this way of working. */
export interface OnlyClaude {
  why: string;
  instead?: ChatMode;
}
export const onlyClaude = (why: string | null, mode: ChatMode | null): OnlyClaude | null =>
  why !== null ? { why } : mode === "plan" ? { why: `Only Claude works in ${MODE_NAMES.plan}. Pick a model here and this chat goes on in ${MODE_NAMES.investigate}, which changes no files either.`, instead: "investigate" } : null;
