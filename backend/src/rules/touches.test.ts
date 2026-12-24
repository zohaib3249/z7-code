import { test } from "node:test";
import assert from "node:assert/strict";
import { rulesHome } from "../test/rulesRepo.ts";

const patch = (...lines: string[]) => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +10,${lines.length} @@\n same\n${lines.join("\n")}\n`;

test("a change to something another repo uses is named, as sure as it is", (t) => {
  const { team, project, put } = rulesHome(t);
  put("team/repos/demo-rewards/repo.yml", `name: demo-rewards
connections:
  - id: kinesis:points-{env}
    direction: out
    config: POINTS_STREAM
    evidence: [src/send.py:3, .github/workflows/deploy.yml:9]
  - id: postgres:rewards.rewards.reward_ledger
    direction: both
    evidence: [src/models/ledger.py:18-20]
  - id: postgres:rewards.rewards.actions
    direction: both
  - id: api:demo-rewards/v1/points
    direction: out
`);
  put("team/repos/demo-partner-reports/repo.yml", "name: demo-partner-reports\nconnections:\n  - {id: 'postgres:rewards.rewards.reward_ledger', direction: in}\n  - {id: 'postgres:rewards.rewards.actions', direction: in}\n");
  put("team/repos/demo-reddit/repo.yml", "name: demo-reddit\nconnections:\n  - {id: 'kinesis:points-{env}', direction: in}\n  - {id: 'api:demo-rewards/v1/points', direction: in}\n");
  const look = (path: string, ...lines: string[]) => team.touches(project.id, [{ path, patch: patch(...lines) }]).map((x) => [x.repo, x.what, x.line, x.sure]);

  assert.deepEqual(look("src/a.py", '+NAME = "points-dev"'), [["demo-reddit", "stream points-{env}", 11, true]]);
  assert.deepEqual(look("src/a.py", "+x = 1", "-name = f'points-{env}'"), [["demo-reddit", "stream points-{env}", 12, true]], "also when it is taken out");
  assert.deepEqual(look("src/a.ts", "+const s = `points-${stage}`"), [["demo-reddit", "stream points-{env}", 11, true]]);
  assert.deepEqual(look("src/a.py", "+os.environ['POINTS_STREAM']"), [["demo-reddit", "stream points-{env}", 11, false]]);
  assert.deepEqual(look("src/q.sql", "+ALTER TABLE rewards.reward_ledger DROP COLUMN key"), [["demo-partner-reports", "table rewards.rewards.reward_ledger", 11, true]]);
  assert.deepEqual(look("src/models/ledger.py", "+    new_column = 1"), [["demo-partner-reports", "table rewards.rewards.reward_ledger", null, false]], "the file that writes it");
  assert.deepEqual(look("src/api.py", "+@app.get('/v1/points')"), [["demo-reddit", "API demo-rewards/v1/points", 11, true]]);
  for (const [path, line] of [["src/a.py", "+endpoints-dev = 1"], ["src/a.py", "+actions = []"], ["README.md", "+points-dev"], [".github/workflows/deploy.yml", "+  a: b"]] as const) assert.deepEqual(look(path, line), [], line);
  assert.match(team.touches(project.id, [{ path: "a.py", patch: patch('+"points-dev"') }])[0]!.text, /^demo-reddit uses the stream points-\{env\} too/);
  assert.match(team.touches(project.id, [{ path: "a.py", patch: patch("+POINTS_STREAM") }])[0]!.text, /may use/);
});

test("without a rules repo there is nothing to say; a file that broke counts as it was before", (t) => {
  const { team, project, put } = rulesHome(t);
  const files = [{ path: "a.sql", patch: patch("+rewards.reward_ledger") }];
  assert.equal(team.touches(project.id, files).length, 1);
  put("team/repos/demo-rewards/repo.yml", "a: {");
  assert.equal(team.touches(project.id, files).length, 1);
  team.settings.update({ teamRepo: null });
  assert.deepEqual(team.touches(project.id, files), []);
});
