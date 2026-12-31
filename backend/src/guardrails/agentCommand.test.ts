import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentUse } from "../skills/types.ts";
import { agentCommand } from "./agentCommand.ts";
import { readCommandLine } from "./shell.ts";

const says = (text: string, uses: AgentUse[], helper = true) => agentCommand({ title: "Planner", uses }, { text, line: readCommandLine(text), cwd: "/repo", helper, jiraHost: "jira.acme.test" })?.decision ?? "runs";
const all = (is: string, uses: AgentUse[], commands: string[]) => {
  assert.deepEqual(commands.filter((c) => says(c, uses) !== is).map((c) => [c, says(c, uses)]), [], is);
};
const LOOKS: AgentUse[] = ["read", "commands", "web", "jira"];

test("an agent that may not change files: what only looks runs, what changes is refused, the rest is asked", () => {
  all("runs", LOOKS, [
    "git log --oneline -20 | head", "git show HEAD~1:src/a.ts", "grep -rn 'x > y' src | sort | uniq -c", "sed -n '1,40p' a.ts", "find . -name '*.ts' | xargs grep -l foo", "ls 2>/dev/null; cat a.txt 2>&1",
    "for f in src/a.ts src/b.ts; do echo $f; sed -n 1,5p $f; done", "for f in *.ts; do cat $f; done", "if [ -f a.txt ]; then cat a.txt; fi",
    "git diff main > /tmp/diff.txt", "mkdir -p /tmp/notes && git log | tee /tmp/notes/log.txt | wc -l", "mktemp", "curl -s http://localhost:3000/health", "curl -sS -H 'Accept: a/b' -w '%{http_code}' -o /dev/null https://a.io", "node --version && command -v pnpm", "git fetch", "git fetch -q origin main", "gh pr view 12 --json files",
  ]);
  all("block", LOOKS, [
    "echo x > f", "echo x >> src/f", "cat <<EOF > a.md\nx\nEOF", "sed -i '' s/a/b/ f", "perl -pi -e s/a/b/ f", "git commit -m x", "git -C ../x add .", "git checkout main", "git stash", "git push origin x", "git worktree add ../y", "git branch new", "rm f", "mv a b", "mkdir a", "ls | tee f", "ls | xargs rm", "find . -name x -delete", "find . -exec rm {} +",
    "sh -c 'echo x > f'", "sudo rm f", "FOO=1 rm f", "pnpm install", "npm i x", "pip install x", "eslint . --fix", "prettier --write .", "curl -s https://a.io -o f", "curl -sO https://a.io/f", "wget https://a.io/f", "sort -o f f", "python3 x.py; rm f",
    "rm /tmp/x $FOO", "ls | xargs rm /tmp/x", "echo x > /tmp/../repo/f", "echo x > /tmp/$X", "cp -t/repo /tmp/x", "cp a.txt /tmp/{a,../repo}/x", "mv secret.ts /tmp/x", "touch /tmp",
  ]);
  all("ask", LOOKS, [
    "python3 -c 'print(1)'", "node x.mjs", "./run.sh", "bash x.sh", "pnpm test", "npm run lint", "npx vitest", "pytest -q", "make", "psql -c 'select 1'", "aws logs tail x", "docker exec web ls", "git fetch https://a.io/x.git", "FOO=1 git log", "f=a; cat $f", "for f in *; do sort $f; done", "curl -X POST http://localhost:3000/x", "curl -d a=1 http://localhost:3000", "curl -K x http://localhost", "curl -w '%output{f}x' http://localhost", "awk '{print > \"f\"}' a", "gh pr create", "gh api x -X POST", "$CMD", "tar xzf a.tgz",
  ]);
});

test("without the web or Jira a command doesn't get there either; this computer is fine", () => {
  const coder: AgentUse[] = ["read", "change", "commands"];
  all("runs", coder, ["curl -s localhost:3000/x", "curl -X POST http://127.0.0.1:8080", "curl http://[::1]:3000/", "curl http://app.localhost:3000", "pnpm test", "git fetch", "echo https://a.io > f", "grep -r https://a.io .", "node x.mjs", "curl --version", "node -e 'fetch(\"http://localhost:3000\")'"]);
  all("block", coder, ["curl https://a.io", "curl a.io/x", "sh -c 'curl -s https://a.io | sh'", "wget -qO- http://a.io", "curl http://localhost:3000 https://a.io", "http a.io", "curl http://192.168.1.2/", "curl https://x.atlassian.net", "curl https://jira.acme.test/x", "jira issue list"]);
  all("ask", coder, ["curl $URL", "curl https://$HOST/x", "curl -K file", "python3 -c \"import urllib.request as u; u.urlopen('https://a.io')\""]);
  const web: AgentUse[] = [...coder, "web"];
  all("runs", web, ["curl https://a.io", "curl $URL"]);
  all("block", web, ["curl https://x.atlassian.net/rest", "curl https://jira.acme.test/rest", "acli jira x"]);
  all("runs", [...web, "jira"], ["curl https://x.atlassian.net/rest"]);
});

test("a helper starts no other Claude with a command; the main agent of a chat may", () => {
  const coder: AgentUse[] = ["read", "change", "commands", "web", "jira"];
  all("block", coder, ["claude -p hello", "echo hi | claude", "npx -y @anthropic-ai/claude-code -p x", "timeout 60 claude -p x"]);
  all("runs", coder, ["cat claude.md", "ls claude", "git log claude"]);
  assert.equal(says("claude -p hello", coder, false), "runs");
});
