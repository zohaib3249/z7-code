import { fields, placeOf, projectOf, reload, textOf } from "../skills/methods.ts";
import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { RepoDocs } from "./docs.ts";
import type { MapView } from "./mapView.ts";
import type { Rules } from "./rules.ts";
import type { RuleAsked, RuleRef } from "./types.ts";
import type { RepoUpdates } from "./update.ts";
import type { RuleWriter } from "./writer.ts";

function refOf(value: unknown): RuleRef {
  const { place, path } = fields(value);
  const at = place === "also" ? place : placeOf(place);
  if (at === "builtin" || at === "plugin") throw reload();
  return { place: at, path: textOf(path) };
}

export function registerRuleMethods(registry: MethodRegistry, rules: Rules, writer: RuleWriter, docs: RepoDocs, map: () => MapView, updates: RepoUpdates): void {
  registry.register("repos.map", () => map());
  registry.register("repos.state", () => updates.state());
  registry.register("repos.update", (params) => updates.start(textOf(fields(params).commandId), textOf(fields(params).name)));
  registry.register("repos.sendUpdate", (params) => updates.send(textOf(fields(params).commandId), textOf(fields(params).id)));
  registry.register("rules.ask", (params) => {
    const { commandId, projectId, asked } = fields(params);
    const { kind, text, everyRepo, before, change } = fields(asked);
    if (!["say", "learn", "disagree"].includes(kind as string)) throw reload();
    const old = before === undefined ? null : writer.get(textOf(before)).result;
    if (before !== undefined && !old) throw new AppError("not_found", "This rule is not there any more. Ask the rule writer again.");
    return writer.start(textOf(commandId), projectOf(projectId), { kind: kind as RuleAsked["kind"], text: textOf(text, 5_000), ...(everyRepo === true ? { everyRepo } : {}), ...(old ? { before: old, change: textOf(change, 5_000) } : {}) });
  });
  registry.register("rules.talk", (params) => ({ jobs: writer.list(projectOf(fields(params).projectId)) }));
  registry.register("rules.add", (params) => {
    const { id, n } = fields(params);
    if (!Number.isInteger(n)) throw reload();
    return writer.add(textOf(id), n as number);
  });
  registry.register("docs.view", (params) => docs.view(textOf(fields(params).projectId)));
  registry.register("docs.write", (params) => docs.start(textOf(fields(params).commandId), textOf(fields(params).projectId)));
  registry.register("docs.send", (params) => docs.send(textOf(fields(params).commandId), textOf(fields(params).id)));
  registry.register("rules.list", (params) => rules.list(projectOf(fields(params).projectId)));
  registry.register("rules.count", (params) => ({ count: rules.count(projectOf(fields(params).projectId)) }));
  registry.register("rules.get", (params) => rules.get(projectOf(fields(params).projectId), refOf(fields(params).rule)));
  registry.register("rules.save", (params) => {
    const { projectId, rule, fields: given, version } = fields(params);
    return rules.save(projectOf(projectId), refOf(rule), given, version === null ? null : textOf(version));
  });
  registry.register("rules.remove", (params) => {
    const { projectId, rule, version } = fields(params);
    return rules.remove(projectOf(projectId), refOf(rule), textOf(version));
  });
}
