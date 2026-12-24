import { test } from "node:test";
import assert from "node:assert/strict";
import { fileChange, readOnly } from "../runs/readOnly.ts";
import { readRule } from "./rules.ts";
import { readCommandLine } from "./shell.ts";

const never = readRule("change migrations/old");
const changes = (command: string) => never.matches({ tool: "Bash", input: { command }, cwd: "/repo", roots: ["/repo"], line: readCommandLine(command) });
const F = "migrations/old/a.sql";

test("a guardrail against changing files lets everything through that only reads them", () => {
  const reads = [
    `awk 'NR>=10 && NR<=20 {print $1}' ${F}`, `nl ${F}`, `md5 ${F}`, `cat ${F} | head -5`, `less ${F}`, `uniq ${F}`, `sort ${F} | uniq -c`, `sed -n '1,20p' ${F}`, `sed 's/a/b/' ${F}`, `column -t ${F}`,
    "find migrations/old -name '*.sql'", "find migrations/old -type f -exec grep -l foo {} +", "find migrations/old -exec wc -l {} \;", "ls migrations/old | xargs grep x", `for f in migrations/old/*.sql; do head -3 "$f"; done`,
    `git show main:${F}`, `git grep -n x -- migrations/old`, `git log -3 -- ${F}`, `git diff main..HEAD -- migrations/old`, `git fetch -q; git -C /repo blame ${F}`, `cat ${F} 2>/dev/null`, `cat ${F} > /tmp/copy.sql`,
  ];
  assert.deepEqual(reads.filter(changes), []);
});

test("whatever could write to a file it names counts as a change of it, by argument, option or program text", () => {
  const writes = [
    `uniq x ${F}`, `uniq -c x ${F}`, `sort -o ${F} x`, `sort -o${F} x`, `sort --output=${F} x`, `sed -i '' s/a/b/ ${F}`, `sed -i.bak s/a/b/ ${F}`, `sed -n 'w ${F}' x`, `sed 's/a/b/w ${F}' x`, `sed 's/window/b/;w${F}' x`, `sed -e '1w ${F}' x`,
    "find migrations/old -delete", "find migrations/old -name '*.sql' -exec rm {} +", "find migrations/old -exec sed -i '' s/a/b/ {} \;", `find . -fprint ${F}`, `find . -fls ${F}`,
    `ls | tee ${F}`, `tee -a ${F} < x`, `git diff --output=${F}`, `git diff --output ${F}`, `git checkout main -- ${F}`, `git -c core.pager=x log -- ${F}`,
    `awk '{print > "${F}"}' x`, `awk '{print >> "${F}"}' x`, `awk '{print | "tee ${F}"}' x`, `awk 'BEGIN{system("rm ${F}")}'`, `awk -v out=${F} '{print > out}' x`, `awk -i inplace '{print}' ${F}`,
    `dd if=x of=${F}`, `cp x ${F}`, `install -m 644 x ${F}`, `ln -sf x ${F}`, `truncate -s 0 ${F}`, "tar -xf a.tar -C migrations/old", `tar -cf ${F} src`, `tar -cf${F} src`, "ls migrations/old/* | xargs rm", `echo ${F} | xargs -I{} mv {} /tmp`, `echo ${F} | xargs -n 1 sed -i '' s/a/b/`,
    `for f in migrations/old/*; do rm "$f"; done`, `for f in migrations/old/*; do sed -i '' s/a/b/ "$f"; done`, `tree -o ${F}`, `less -o ${F} x`, `echo x > ${F}`, `cat x 2> ${F}`, "rm -rf migrations", "mv migrations /tmp",
    `some-program ${F}`, `python3 fix.py ${F}`,
  ];
  assert.deepEqual(writes.filter((c) => !changes(c)), []);
});

test("a chat that changes nothing goes by the same list", () => {
  for (const c of [`uniq x ${F}`, `sort -o ${F} x`, `less -o ${F} x`, "find . -exec rm {} +"]) assert.notEqual(fileChange(c, "/repo").does, "looks", c);
  for (const c of [`awk 'NR>=10' ${F}`, `nl ${F}`, `less ${F}`, "find . -exec grep -l x {} +"]) assert.equal(fileChange(c, "/repo").does, "looks", c);
});

test("git options that write or start something are seen under a shortened name too", () => {
  const passes = (command: string) => readOnly("Bash", { command }) === null;
  for (const bad of ["git diff --outpu=x", "git log --out x", "git diff --ext-d", "git show --textc", "git cat-file --filters HEAD:x", "git cat-file --filt HEAD:x", "git grep --open-f=vi a", "git branch -a new"]) assert.equal(passes(bad), false, bad);
  for (const good of ["git diff --stat", "git log --oneline --all", "git branch -a --contains HEAD", "git diff --name-only main", "git log --format=%h --first-parent"]) assert.equal(passes(good), true, good);
});
