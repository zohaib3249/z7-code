import type { SkillList, SkillRow } from "../../../../shared/protocol.ts";
import { Icon } from "../icons.tsx";
import { useSearched, useSteps } from "../long.tsx";
import { PartRow, Row } from "../settings/bits.tsx";

const FROM: Record<SkillRow["place"], string> = { builtin: "Comes with Z7 Code", plugin: "From a plugin", computer: "In the app’s own folder on this computer", team: "Shared by all repos", teamRepo: "Only for this repo, from the skills repo", repo: "From the repo itself" };
const fromOf = (s: SkillRow) => (!s.used ? "Not used here: replaced by one with the same name" : s.listed ? "Shared, listed in repo.yml" : FROM[s.place]);

/** The skills agents have here without the user adding them, and which shared ones this repo leaves out. */
export function RepoSkills({ list }: { list: SkillList }) {
  const own = list.skills.filter((s) => s.plugin === undefined);
  const left = own.filter((s) => s.listed === false);
  const used = useSearched(own.filter((s) => s.listed !== false), (s) => `${s.name} ${s.description}`, "Search these skills");
  const others = useSteps(left);
  return (
    <>
      {list.broken.map((b) => (
        <Row key={b.path} title={b.path.endsWith("/repo.yml") ? "The list needs a look" : "Can’t be used"} about={<><p className="font-mono text-xs">{b.path}</p><p className="text-ask">{b.why}</p></>} />
      ))}
      <PartRow>{used.find}</PartRow>
      {used.shown.map((s) => (
        <Skill key={`${s.place}/${s.name}`} skill={s} />
      ))}
      {own.length > left.length && used.found.length === 0 && <Row title="Nothing has these words" />}
      <PartRow>{used.more}</PartRow>
      {left.length > 0 && (
        <details className="group border-t border-line py-2">
          <summary className="flex list-none [&::-webkit-details-marker]:hidden min-h-8 cursor-pointer items-center gap-1.5 text-sm text-quiet hover:text-ink">
            <Icon name="right" size={13} className="transition-transform group-open:rotate-90" />
            Shared skills this repo doesn’t use ({left.length})
          </summary>
          <p className="py-1 text-sm text-quiet">Its file repo.yml in the skills repo doesn’t list them. To use one, add its name there under “skills”.</p>
          {others.shown.map((s) => (
            <Skill key={s.name} skill={s} />
          ))}
          <PartRow>{others.more}</PartRow>
        </details>
      )}
    </>
  );
}

const Skill = ({ skill }: { skill: SkillRow }) => (
  <Row
    title={skill.name}
    about={
      <div title={skill.file}>
        <p className="line-clamp-2">{skill.description}</p>
        {skill.listed !== false && <p className="text-xs">{fromOf(skill)}</p>}
        {skill.problems.map((p) => (
          <p key={p} className="text-xs text-ask">
            {p}
          </p>
        ))}
      </div>
    }
  />
);
