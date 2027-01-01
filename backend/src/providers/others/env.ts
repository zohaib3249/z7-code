import { join } from "node:path";
import { withPath } from "../../lib/onWindows.ts";
import { withInstalled } from "../install.ts";
import type { OtherProgram, Place } from "./programs.ts";

/** Of the app, or of a Claude Code that started it. */
const NOT_THEIRS = /^(ANTHROPIC_|CLAUDE|Z7_|ELECTRON_RUN_AS_NODE$|SSH_AUTH_SOCK$|GH_TOKEN$|GITHUB_TOKEN$|T3)/;

/** What a program and its commands get. `tmp` = the one place where they can put something down. */
export function otherEnv(program: OtherProgram, place: Place, source: NodeJS.ProcessEnv, tmp: string): NodeJS.ProcessEnv {
  const cache = join(place.own, "cache");
  return {
    ...withPath(Object.fromEntries(Object.entries(source).filter(([name]) => !NOT_THEIRS.test(name))), withInstalled(source, place.home)),
    HOME: place.home,
    TMPDIR: tmp,
    // Installs write into the user's caches otherwise, and those are closed.
    npm_config_cache: join(cache, "npm"),
    PIP_CACHE_DIR: join(cache, "pip"),
    XDG_CACHE_HOME: cache,
    GIT_TERMINAL_PROMPT: "0",
    ...program.env(place),
    ...place.account?.vars,
  };
}
