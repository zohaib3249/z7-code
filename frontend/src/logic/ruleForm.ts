import type { RuleAdd, RuleFields, RuleFile, RuleIdea, RuleRef, RuleRow, RuleTried, RuleWhen } from "../../../shared/protocol.ts";
import { HREF } from "./route.ts";

export const WHENS: readonly { id: RuleWhen; text: string }[] = [
  { id: "always", text: "always" },
  { id: "ui", text: "when UI files change" },
  { id: "tests", text: "when tests change" },
  { id: "files", text: "when these files change" },
  { id: "needed", text: "when the task is about it" },
];

export const whenText = (r: Pick<RuleRow, "when" | "files" | "about">): string => {
  switch (r.when) {
    case "always":
      return "Always read";
    case "ui":
      return "When UI files change";
    case "tests":
      return "When tests change";
    case "files":
      return `When ${r.files.join(", ")} ${r.files.length === 1 ? "changes" : "change"}`;
    case "needed":
      return r.about ? `When needed: ${r.about}` : "When needed";
  }
};

export const ruleHref = (base: string, { place, path }: RuleRef) => `${base}/${place}/${encodeURIComponent(path)}`;
export const rulesBase = (projectId: string | null, none: string) => `${HREF.rules}/${encodeURIComponent(projectId ?? none)}`;
/** Where changes that are not saved yet are kept. */
export const editsKey = (projectId: string | null, { place, path }: RuleRef) => `rule:${place === "computer" || place === "team" ? "" : (projectId ?? "")}/${place}/${path}`;

export const ruleFieldsOf = ({ when, files, about, text }: RuleFile): RuleFields => ({ when, files, about, text });
const plain = (f: RuleFields) => ({ when: f.when, files: f.when === "files" ? f.files.map((x) => x.trim()).filter(Boolean) : [], about: f.when === "needed" ? f.about?.trim() || null : null, text: f.text.trimEnd() });
export const sameRule = (a: RuleFields, b: RuleFields) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
export function ruleDifferences(mine: RuleFields, theirs: RuleFields): { what: string; mine: string; theirs: string }[] {
  const [a, b] = [plain(mine), plain(theirs)];
  const said = (f: RuleFields) => whenText({ ...f, about: f.about });
  return [
    { what: "When agents read it", mine: said(a), theirs: said(b) },
    { what: "Rules", mine: a.text, theirs: b.text },
  ].filter((d) => d.mine !== d.theirs);
}

const n = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`);
/** Only what was really done and really found. */
export function triedText({ changes, of, broken }: RuleTried): string {
  const kind = of === "ui" ? "UI " : of === "tests" ? "test " : "";
  const what = n(changes, `last ${kind}change`, `${kind}changes`.trim());
  const on = changes === 1 ? `I tried it on your ${what}.` : `I tried it on your last ${what}.`;
  if (broken.length === 0) return `${on} ${changes === 1 ? "It keeps to the rule already." : "All of them keep to the rule already."}`;
  if (changes === 1) return `${on} It breaks the rule:`;
  return `${on} ${broken.length === 1 ? "1 of them breaks" : `${broken.length} of them break`} the rule:`;
}
export function lookedText({ filesRead, pullsRead }: RuleIdea): string | null {
  const parts = [filesRead > 0 && n(filesRead, "1 file", "files"), pullsRead > 0 && n(pullsRead, "the comments on 1 pull request", "pull requests with comments")].filter(Boolean);
  return parts.length === 0 ? null : `Read ${parts.join(" and ")}.`;
}
export const nameOfAdd = (a: Pick<RuleAdd, "path">) => a.path.split("/").at(-1)!;
