import { statSync } from "node:fs";
import { join } from "node:path";
import { notHere } from "../../../shared/notHere.ts";
import type { Project } from "../chats/types.ts";
import type { Agents } from "../skills/agents.ts";
import { tilde } from "../skills/places.ts";
import type { SkillFiles } from "../skills/skillFiles.ts";
import { FILE, kindOf, type Neighbour, type RepoMap } from "./repoMap.ts";

/** A stream, table, bucket or API, as one repo uses it. */
export interface SharedThing {
  id: string;
  /** "stream" */
  kind: string;
  /** Its name without the kind. */
  name: string;
  direction: "in" | "out" | "both";
  what: string;
  config: string | null;
  files: string[];
}
export interface MappedRepo {
  name: string;
  github: string | null;
  summary: string;
  things: SharedThing[];
  near: Pick<Neighbour, "name" | "gives" | "takes" | "same">[];
  /** Made for this repo. */
  agents: { name: string; title: string; description: string }[];
  skills: { name: string; description: string }[];
  /** What the page goes by for a new chat; null when it is not known where the repo is. */
  repoId: string | null;
  /** Its folder on this computer. */
  here: string | null;
  /** Its file can't be read now; this is what it said before. */
  old: boolean;
}
export interface MapView {
  /** The rules repo. Null = none is set, or it is not there. */
  folder: string | null;
  repos: MappedRepo[];
  broken: { path: string; why: string }[];
  /** When one of the files was changed on this computer last. */
  changedAt: string | null;
}

export function mapView({ map, teamRepo, agents, skillFiles, folderOf, projects }: { map: Pick<RepoMap, "whole">; teamRepo: string | null; agents: Agents; skillFiles: SkillFiles; folderOf: (repo: string) => string | null; projects: readonly Project[] }): MapView {
  if (teamRepo === null) return { folder: null, repos: [], broken: [], changedAt: null };
  const { repos, broken } = map.whole();
  return {
    folder: tilde(teamRepo),
    broken,
    changedAt: newestOf(repos.map((r) => join(r.folder, FILE))),
    repos: repos.map((r): MappedRepo => {
      const here = folderOf(r.name);
      const [owner, name] = r.github?.split("/") ?? [];
      const away = owner && name ? notHere({ host: "github.com", owner, name }) : null;
      // The rules repo knows it by name, also when its code is not here.
      const known = notHere({ host: "github.com", owner: "team", name: r.name });
      return {
        name: r.name,
        github: r.github,
        summary: r.summary,
        things: r.connections.map(({ id, ...c }) => ({ id, kind: kindOf(id), name: id.slice(id.indexOf(":") + 1).replace(/^unresolved:/, ""), direction: c.direction, what: c.what, config: c.config, files: c.files })),
        near: r.neighbours.map(({ name, gives, takes, same }) => ({ name, gives, takes, same })),
        agents: agents.list(known).agents.filter((a) => a.place === "teamRepo" && a.used).map((a) => ({ name: a.name, title: a.title, description: a.description })),
        skills: skillFiles.used(known).filter((s) => s.place === "teamRepo" || s.listed === true).map((s) => ({ name: s.name, description: s.description })),
        repoId: projects.find((p) => p.rootPath === here)?.id ?? away,
        here: here === null ? null : tilde(here),
        old: r.old === true,
      };
    }),
  };
}

function newestOf(paths: readonly string[]): string | null {
  const times = paths.map((p) => statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  const newest = Math.max(0, ...times);
  return newest === 0 ? null : new Date(newest).toISOString();
}
