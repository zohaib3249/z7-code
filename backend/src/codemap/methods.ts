import { AppError } from "../lib/errors.ts";
import { fields, textOf } from "../skills/methods.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { CodeMap } from "./codeMap.ts";

export function registerCodeMapMethods(registry: MethodRegistry, map: CodeMap): void {
  registry.register("codemap.list", () => ({ on: map.isOn(), folders: map.list() }));
  registry.register("codemap.again", (params) => {
    const path = textOf(fields(params).path);
    const repo = map.list().find((f) => f.path === path);
    if (!repo) throw new AppError("not_found", "This repo is not in the app any more. Reload the page.");
    if (!repo.there) throw new AppError("conflict", "The folder of this repo is not there right now. Connect the disk it is on, or add the repo again.");
    void map.again(path).catch((err: unknown) => console.error("the code of a repo could not be read again", err));
    return {};
  });
}
