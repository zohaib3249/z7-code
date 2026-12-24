import { existsSync, realpathSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import { HELPER } from "../skills/builtin.ts";
import type { AgentList, AgentSnapshot, SkillList } from "../skills/types.ts";
import { titleOf } from "../../../shared/agentName.ts";
import type { Places } from "../skills/places.ts";
import { throughText, type RepoMapView } from "./repoMap.ts";
import { isPage, type ToldRule } from "./rules.ts";
import type { Given, GivenItem, RuleList, RuleRow } from "./types.ts";

export interface GivenParts {
  projectId: string;
  list: RuleList;
  told: readonly ToldRule[];
  skills: SkillList;
  agents: AgentList;
  snapshot: AgentSnapshot;
  map: RepoMapView;
  /** There is a rules repo, but nothing in it about this repo. */
  unknown: boolean;
  /** The repo is not on this computer yet. */
  away: boolean;
}

const pageOf = (kind: "rules" | "agents", ...parts: string[]) => `/skills/${kind}/${parts.map(encodeURIComponent).join("/")}`;

/** Names what `skillsFor` hands to Claude, and what it could not. */
export function givenOf({ projectId, list, told, skills, agents, snapshot, map, unknown, away }: GivenParts): Given {
  const rule = (r: RuleRow): GivenItem => {
    const mine = told.find((t) => t.place === r.place && t.path === r.path);
    return { kind: isPage(r) ? "page" : "rule", title: r.title, about: mine?.holds ? capital(mine.holds) : null, when: whenOf(r), href: pageOf("rules", projectId, r.place, r.path), warning: r.broken };
  };
  const helpers = snapshot.helpers;
  /** The repo has one of its own with that name, so the shared one is not used. */
  const own = (name: string, all: readonly { name: string; place: string; used: boolean }[]) => (all.some((x) => x.used && x.name === name && x.place === "repo") && all.some((x) => !x.used && x.name === name) ? ". This repo’s own, in place of the shared one with the same name" : "");
  const items: GivenItem[] = [
    ...list.rules.map(rule),
    ...skills.skills.filter((s) => s.used).map((s): GivenItem => ({ kind: "skill", title: titleOf(s.name), about: s.description, when: ((snapshot.skills ?? []).includes(s.name) ? "Named first for this agent, opened when a step needs it" : "Opened when a step needs it") + own(s.name, skills.skills), href: null, warning: s.problems[0] ?? null })),
    ...skills.broken.map((b): GivenItem => ({ kind: "skill", title: b.path, about: null, when: null, href: null, warning: b.why })),
    ...helpers.map((h): GivenItem => ({ kind: "agent", title: h.title, about: h.description, when: (h.of ? `Called when the job touches ${h.of.repo}` : h.name === HELPER && h.folder === "" ? "Called when you ask for a helper, or to look up several things at once" : "Called when the job is its") + (h.of ? "" : own(h.name, agents.agents)), href: placeOf(agents, h.name) && pageOf("agents", projectId, placeOf(agents, h.name)!, h.name), warning: null })),
    ...(helpers.length > 0 ? agents.broken : []).map((b): GivenItem => ({ kind: "agent", title: b.path, about: null, when: null, href: null, warning: b.why })),
    ...map.neighbours.map((n): GivenItem => ({ kind: "repo", title: n.name, about: capital(throughText(n.through) || n.summary), when: null, href: null, warning: null })),
    ...map.broken.map((b): GivenItem => ({ kind: "repo", title: b.path, about: null, when: null, href: null, warning: `What this repo shares with others is not known. ${b.why}` })),
  ];
  const nothing = unknown ? "The skills repo has no pages about this repo yet, so agents only get what holds for every repo." : null;
  return { items, warning: [list.note ?? nothing, away ? "The files of the repo itself, like CLAUDE.md, are read once it is on this computer." : null].filter(Boolean).join(" ") || null };
}

function whenOf(r: RuleRow): string {
  switch (r.when) {
    case "always":
      return r.tooLong ? "Too long to be in view: opened before it starts" : "In view from the start";
    case "ui":
      return "Before it changes UI files";
    case "tests":
      return "Before it changes tests";
    case "files":
      return `Before it changes ${r.files.join(", ")}`;
    case "needed":
      return r.about ? `Opened when: ${r.about}` : "Opened when the task is about it";
  }
}
const placeOf = (agents: AgentList, name: string) => agents.agents.find((a) => a.used && a.name === name)?.place ?? null;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Ledger" for a page or rule file that an agent opens; null = it is something else. `path` = full. */
export function pageTitle(places: Places, projectId: string | null, path: string): string | null {
  if (!path.endsWith(".md")) return null;
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const at = real(path);
  for (const { place, root } of places.all(projectId).reverse()) {
    if (place === "teamRepo") continue;
    const parts = relative(real(root), at).split(sep);
    const title = titleOf(basename(at, ".md").toLowerCase());
    if (place === "repo" && parts[0] === ".code") return title;
    if (place === "repo" && parts[0] !== ".." && parts.at(-1) === "CLAUDE.md") return parts.length === 1 || parts[0] === ".claude" ? "CLAUDE.md" : `CLAUDE.md of ${parts.slice(0, -1).join("/")}`;
    if (place === "repo" && parts[0] === ".claude" && parts[1] === "rules") return title;
    if (place === "computer" && parts[0] === "rules") return title;
    if (place !== "team") continue;
    if (parts[0] === "global" && parts[1] === "rules") return title;
    if (parts[0] === "repos" && parts.length === 3) return `${title} of ${parts[1]}`;
  }
  return null;
}
