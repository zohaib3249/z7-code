import type { Span } from "../../../shared/language.ts";
import { AppError } from "../lib/errors.ts";
import type { MethodRegistry } from "../ws/methods.ts";
import type { Languages } from "./languages.ts";

const RELOAD_MESSAGE = "The page sent something the server could not read. Reload the page and try again.";
const wrong = () => new AppError("bad_request", RELOAD_MESSAGE);

const fields = (params: unknown) => (params ?? {}) as Record<string, unknown>;
const text = (value: unknown, most = 4096): string => {
  if (typeof value !== "string" || value === "" || value.length > most || value.includes("\0")) throw wrong();
  return value;
};
const number = (value: unknown): number => {
  if (!Number.isInteger(value) || (value as number) < 1) throw wrong();
  return value as number;
};
const oneOf = <T extends string>(value: unknown, all: readonly T[]): T => {
  if (!all.includes(value as T)) throw wrong();
  return value as T;
};
const spanFrom = (value: unknown): Span => {
  if (!Array.isArray(value) || value.length !== 4) throw wrong();
  return value.map(number) as Span;
};

/** For the user's own editor. */
export function registerLanguageMethods(registry: MethodRegistry, languages: Languages): void {
  const file = (params: unknown): [string, string] => {
    const path = text(fields(params).path);
    if (path.startsWith("/") || path.split("/").some((p) => p === "" || p === "." || p === ".." || p === ".git")) throw new AppError("bad_request", "This is not a file of this chat.");
    return [text(fields(params).threadId), path];
  };
  const at = (params: unknown) => ({ line: number(fields(params).line), column: number(fields(params).column) });

  registry.register("language.text", (params) => {
    const { text: words } = fields(params);
    if (typeof words !== "string") throw wrong();
    return languages.text(...file(params), words);
  });
  registry.register("language.close", (params) => {
    languages.close(...file(params));
    return {};
  });
  registry.register("language.problems", (params) => languages.problems(...file(params), oneOf(fields(params).of, ["names", "rules"])));
  registry.register("language.suggest", (params) => languages.suggest(...file(params), at(params), typeof fields(params).sign === "string" ? text(fields(params).sign, 4) : null));
  registry.register("language.more", (params) => languages.more(text(fields(params).id)));
  registry.register("language.hover", (params) => languages.hover(...file(params), at(params)));
  registry.register("language.places", (params) => languages.places(...file(params), at(params), oneOf(fields(params).what, ["definition", "references", "implementation", "typeDefinition"])));
  registry.register("language.rename", (params) => languages.rename(...file(params), at(params), text(fields(params).name, 500)));
  registry.register("language.call", (params) => languages.call(...file(params), at(params)));
  registry.register("language.colours", (params) => languages.colours(...file(params)));
  registry.register("language.fixes", (params) => languages.fixesAt(...file(params), spanFrom(fields(params).at)));
  registry.register("language.fix", (params) => languages.fix(text(fields(params).id)));
  registry.register("language.tidy", (params) => languages.tidyFile(...file(params), oneOf(fields(params).what, ["format", "imports", "missing", "all"])));
  registry.register("problems.list", (params) => languages.project(text(fields(params).threadId)));
  registry.register("problems.check", (params) => {
    languages.check(text(fields(params).threadId));
    return {};
  });
}
