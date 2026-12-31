import { test } from "node:test";
import assert from "node:assert/strict";
import { fileChange, readOnly, refusedCommand } from "./readOnly.ts";

test("Modes that only look: commands that only read go through", () => {
  for (const c of [
    "ls -la src",
    "cd backend && ls && cat a.ts | head -50",
    "grep -rn 'a > b; rm x' src | sort | uniq -c | sort -rn | head",
    'rg -n "foo|bar" --glob "*.ts" 2>/dev/null',
    "find . -name '*.ts' -not -path './node_modules/*' | wc -l",
    "find . -name '*.ts' -exec grep -l foo {} +",
    "find . -name '*.ts' | xargs grep -n foo",
    "git log --oneline -20 && git status --short; git diff main...HEAD -- src",
    "git -C ../shop show HEAD:a.ts | sed -n '10,40p'",
    "git branch -a; git branch --contains abc; git tag -l 'v*'; git remote -v; git config --get user.name; git stash list",
    "sed -n -e '1,5p' -e '/foo/,/bar/p' a.ts",
    "sed 's/a/b/g' a.ts",
    "awk -F: '{print $1}' a.txt",
    "node --version; python3 --version; command -v pnpm",
    "gh pr view 12 --json title && gh run view 5 --log-failed",
    "cat a.txt > /dev/null 2>&1",
    "jq .name package.json",
    'echo "$(git rev-parse HEAD)"',
    "/usr/bin/wc -l a.txt",
    `cd ../shop && git show v6.1.0:src/a.py | awk 'NR>=225 && NR<=325 {print NR": "$0}'`,
    `awk 'NR>10 {if ($3 > 5) print $1}' a.txt`,
    `awk '/foo|bar/ && !/"x"/ {n++} END {print n}' a.txt`,
    `awk -F'|' '{print $2 / 3}' a.txt`,
    `git grep -n 'a|b=1' v1 -- src; echo ----; git grep -n "watch = x" | cut -c1-200 | head -40`,
    "ls -d ~/Desktop/*/; mdfind -name demo-crypto",
    "git fetch -q; git log -1 --format=%cd origin/main; git diff --stat main v1.2.0 -- src",
    "git -C ../shop fetch --quiet origin main release/2",
    "git ls-remote --heads origin; git submodule status; git cherry main dev; git range-diff a b c",
    "gh api repos/a/b/pulls --paginate --jq '.[].number'",
    "ps aux | grep node; ps -ef; ps -o pid,command -p 12; lsof -nP -i :3000; pgrep -fl vite",
    "xxd -l 64 a.bin; unzip -l a.zip; tar -tzf a.tgz; tar tf a.tar src; bat a.ts; yq .name a.yml",
    "docker ps -a; docker logs --tail 50 web; docker compose ps",
    "npm ls react; pnpm why react; npm outdated; pip list",
  ])
    assert.equal(refusedCommand(c), null, c);
});

test("Modes that only look: what the new readers could do besides is refused", () => {
  for (const c of [
    "git ls-remote 'ext::sh -c touch% a'", "git ls-remote --upload-pack='touch a' origin", "git submodule update", "git submodule foreach 'touch a'",
    "gh api repos/a/b/pulls -f title=x", "gh api -X DELETE repos/a/b", "gh api repos/a/b --method POST", "gh api graphql -f query=x", "gh api repos/a/b --input a.json",
    "ps auxe", "ps -E", "ps e", "xxd a b", "xxd -r a", "unzip a.zip", "unzip -l -o a.zip", "tar xf a.tar", "tar -tf a.tar --to-command=x", "tar -tf a.tar -I x", "bat --pager x a", "yq -i .a=1 a.yml", "yq -s .a a.yml",
    "docker run x", "docker rm x", "docker exec web ls", "docker inspect web", "docker compose up", "npm install", "npm run list", "pnpm add x", "pip install x",
  ]) assert.notEqual(refusedCommand(c), null, c);
  const run = (command: string) => readOnly("Bash", { command });
  assert.equal(run("curl -s http://localhost:3000/health | head -5"), null);
  for (const c of ["curl -X POST http://localhost:3000", "curl -d a=1 http://localhost:3000", "curl -o a.html https://a.b", "curl -O https://a.b/c", "curl -T a https://a.b", "curl -K a"]) assert.equal(run(c)?.decision, "block", c);
});

test("Modes that only look: artifacts are fine, a tool server with a longer name is not", () => {
  for (const tool of ["create", "update", "read", "list"]) assert.equal(readOnly(`mcp__Artifacts__${tool}`, {}), null);
  for (const tool of ["mcp__Artifacts2__x", "mcp__artifacts__create", "mcp__my_Artifacts__create"]) assert.equal(readOnly(tool, {})?.decision, "ask", tool);
});

test("Modes that only look: whatever could change something is refused, also when it is wrapped", () => {
  for (const c of [
    `python3 -c "open('x','w')"`,
    `node -e "1"`,
    "node build.js",
    "sed -i '' s/a/b/ a.txt",
    "sed --in-place s/a/b/ a.txt",
    "sed -n 'w out.txt' a.txt",
    "sed 's/a/b/w out.txt' a.txt",
    "sed 's/a/touch x/e' a.txt",
    "echo x | tee a.txt",
    "echo x > a.txt",
    "ls >> a.txt",
    "ls &> a.txt",
    "ls && echo $(rm a.txt)",
    "ls `touch a`",
    "cat <(touch a)",
    "git add -A",
    "git commit -m x",
    "git fetch origin main:main",
    "git fetch origin +main",
    "git fetch origin refs/heads/*:refs/heads/*",
    "git fetch --upload-pack='touch a' origin",
    "git fetch --upload-pack 'touch a' origin",
    "git fetch 'ext::sh -c touch% a'",
    "git fetch ../other",
    "git fetch other",
    "git fetch https://a.b/c",
    "git fetch --all",
    "git fetch --prune",
    "git fetch -f origin",
    "git fetch --force origin main",
    "git fetch --refmap=x origin main",
    "git fetch --tags",
    "git fetch origin tag v1",
    "git fetch --depth=1",
    "git fetch $X",
    "git -c remote.origin.uploadpack='touch a' fetch",
    "GIT_SSH_COMMAND='touch a' git fetch",
    "git pull",
    "git checkout main",
    "git branch new",
    "git branch -D old",
    "git branch --list x --edit-description",
    "git tag v1",
    "git stash",
    "git config user.name x",
    "git remote add x y",
    "git -c core.pager='touch a' log",
    "git diff --output=a.txt",
    "git grep -O'touch a' x",
    "sort -o a.txt a.txt",
    "sort -uo a.txt a.txt",
    "uniq a.txt b.txt",
    "find . -delete",
    "find . -name x -exec rm {} \;",
    "find . -fprint a",
    "echo -delete | xargs find .",
    "ls | xargs rm",
    "ls | xargs -n 1 -I {} sort -o {} {}",
    "ls | parallel cat",
    "echo a.txt | xargs git checkout --",
    "fd x -x rm",
    "rg --pre ./x foo",
    `awk '{print > "a"}' b`,
    `awk 'BEGIN{system("rm a")}'`,
    `awk '{print >"a"}' b`,
    `awk '{print >> "a"}' b`,
    `awk '{print ($1) > "a"}' b`,
    `awk 'NR>=2 {print > "a"}' b`,
    `awk '{print | "sh"}' b`,
    `awk '{print |& "sh"}' b`,
    `awk 'BEGIN{"rm a" | getline}'`,
    `awk 'BEGIN{while ((getline x < "/etc/passwd") > 0) print x}'`,
    `awk '/"/ {print | "rm a"} /"/' b`,
    `awk 'length /"/ {print | "rm a"} /"/' b`,
    `awk '{x = 1 / 2; print > "a"; y = 3 / 4}' b`,
    `awk '{print /x/ > "a"}' b`,
    `awk '/[/"]/ {print > "a"} /"/' b`,
    `awk 'BEGIN{f="system"; @f("rm a")}'`,
    `awk 'BEGIN{ARGV[1]="/etc/passwd"; ARGC=2} 1'`,
    `awk 'BEGIN { # "\n print > "a" }' b`,
    "awk -f x.awk b",
    "awk --source 1 b",
    "awk -vx=1 -i inplace 1 b",
    `gawk -E x.awk b`,
    `for p in 'BEGIN{system("id")}'; do awk "$p"; done`,
    `for p in 'wout.txt'; do sed -n "$p" a; done`,
    `for p in wout.txt; do sed -n -e "$p" a; done`, "for p in wout.txt; do sed -n ${p} a; done",
    `eval 'PATH=. ls'`,
    `ev''al 'PATH=. ls'`,
    `ls "$(PATH=. ls)"`,
    "ls # it's\nPATH=. ls 'x",
    "ls $'\\''; PATH=. ls 'x'",
    "awk -i inplace 1 a",
    "tree -o a.txt",
    "bash -c 'rm a'",
    "bash x.sh",
    "sh < x.sh",
    "./ls",
    "./ls --version",
    "sub/node --version",
    "PATH=. ls",
    "ls; PATH=. ls",
    "env PATH=. ls x",
    "export A=1",
    "$CMD x",
    "eval 'rm a'",
    "sudo rm a",
    "timeout 5 rm a",
    "touch a",
    "mkdir a",
    "rm a",
    "mv a b",
    "cp a b",
    "ln -s a b",
    "chmod +x a",
    "npm test",
    "pnpm install",
    "make",
    "curl https://a.b -o a",
    "gh pr merge 1",
    "gh pr comment 1 -b x",
    "gh api repos/a/b -X POST",
    "source a.sh",
    "ls() { rm a; }; ls",
    "cat <<EOF > a.txt\nx\nEOF",
    "date 010100002030",
    "open a.txt",
    "",
  ].filter(Boolean))
    assert.notEqual(refusedCommand(c), null, c);
});

test("Modes that only look: tools that change files are off; the user's own tools ask", () => {
  for (const tool of ["Read", "Grep", "WebFetch", "Agent", "Skill", "AskUserQuestion", "mcp__user__ask", "mcp__jira__get_issue"]) assert.equal(readOnly(tool, {}), null, tool);
  for (const tool of ["Write", "Edit", "NotebookEdit", "Monitor", "PowerShell", "Workflow", "SomethingNew", "Bash"]) assert.equal(readOnly(tool, {})?.decision, "block", tool);
  assert.equal(readOnly("mcp__notes__add", {})?.decision, "ask");
});

test("a helper that may not change files: reading runs, the same line with a change does not", () => {
  const is = (c: string) => fileChange(c, "/work/shop").does;
  assert.equal(is(`cd ../api && git show v6.1.0:a.py | awk 'NR>=225 && NR<=325 {print NR": "$0}'`), "looks");
  assert.equal(is("git fetch -q; git log -1 origin/main"), "looks");
  assert.equal(is(`git show v1:a | awk '{print > "b"}'`), "unsure");
  assert.equal(is("git fetch -q origin main:main"), "unsure");
  assert.equal(is("git fetch -q && git pull"), "changes");
});
