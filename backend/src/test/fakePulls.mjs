// The pull requests of the made-up GitHub (see fakeGh.mjs). They stand in the same file, under `pulls`:
// { owner, name, number, title, text, author, branch, base, headSha, state, draft, updatedAt, mergedAt, reviewers: [], checks: [{ name, state, required, runId, log }],
//   comments: [], lines: [], reviews: [], mergeable, blocked, behind, styles, permission, createdAt, fork,
//   pushes: [{ at, by, before, after, forced }] }
// Its commits come from the made-up git server. `pushes` = what was sent to its branch, oldest first; without it all came at once.
// An old commit in `pushes` can be one the server doesn't have (any more). `permission` beside `pulls` = what the account may do in every repo.
// `real: true` = changes come from the made-up git server, and a merge really lands there (`pnpm try`).
// `refuse: [{ call: "text of a call", say, body? }]` = GitHub says no. `cut: true` = the next write arrives, but its answer gets lost.
import { execFileSync } from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const STATE = { ok: "SUCCESS", failed: "FAILURE", running: "PENDING", skipped: "SUCCESS" };

/** Big and small letters are the same to GitHub. */
const same = (x, owner, name) => `${x.owner}/${x.name}`.toLowerCase() === `${owner}/${name}`.toLowerCase();

export function pullApi(args, world, login, save, fail) {
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const path = args.find((a) => a === "graphql" || a.startsWith("repos/"));
  if (!path) return false;
  const method = flag("-X") ?? "GET";
  const body = args.includes("--input") ? JSON.parse(readFileSync(0, "utf8")) : {};
  const refused = (world.refuse ?? []).find((r) => `${method} ${path} ${path === "graphql" ? String(body.query).split("(")[0] : ""}`.includes(r.call));
  if (refused) {
    if (refused.body) process.stdout.write(JSON.stringify(refused.body));
    fail(refused.say);
  }
  const pulls = (world.pulls ??= []);
  const now = new Date().toISOString();
  // Whole at once: the program ends right after, and a pipe holds only 64 KB.
  const say = (value) => {
    const all = Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
    for (let at = 0; at < all.length; ) {
      try {
        at += writeSync(1, all, at);
      } catch (e) {
        if (e.code !== "EAGAIN") throw e;
      }
    }
  };
  /** Written, but nobody hears about it. */
  const wrote = (value) => {
    const cut = world.cut;
    delete world.cut;
    save();
    if (cut) fail("error connecting to api.github.com");
    say(value);
  };
  const nextId = () => (world.lastId = (world.lastId ?? 1000) + 1);
  const strangers = ["stranger"];
  const from = (c) => ({ author_association: strangers.includes(c.user?.login) ? "NONE" : "MEMBER", ...c });
  const user = (name) => ({ login: name, type: name.endsWith("[bot]") ? "Bot" : "User" });

  if (path === "graphql") {
    const { query, variables: v } = body;
    if (query.startsWith("mutation Ready")) {
      const it = pulls.find((x) => `node-${x.number}` === v.id);
      it.draft = false;
      it.updatedAt = now;
      wrote({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
      return true;
    }
    if (query.startsWith("query Mine")) {
      const nodes = (test) => ({ nodes: pulls.filter(test).map(node) });
      const since = /merged:>=(\S+)/.exec(v.merged)[1];
      say({ data: { own: nodes((p) => p.author === login && open(p)), toReview: nodes((p) => open(p) && (p.reviewers ?? []).includes(login)), involved: nodes((p) => open(p) && p.author !== login && !(p.reviewers ?? []).includes(login) && (p.involved ?? []).includes(login)), merged: nodes((p) => p.author === login && p.state === "merged" && (p.mergedAt ?? now) >= since) } });
      return true;
    }
    // `talks: [{ kind: "Issue" | "PullRequest" | "Discussion", owner, name, number, title, text, author, updatedAt, comments: [as of a pull request], given: [{ at, by, to }] }]`
    if (query.startsWith("query Named") || query.startsWith("query Talks")) {
      const words = (c) => ({ databaseId: c.id, body: c.body, url: c.html_url, createdAt: c.created_at, author: { __typename: user(c.user.login).type, login: c.user.login } });
      const of = (kind) => ({ nodes: (world.talks ?? []).filter((x) => x.kind === kind).map((x) => ({ __typename: kind, number: x.number, title: x.title, url: `https://github.com/${x.owner}/${x.name}/issues/${x.number}`, updatedAt: x.updatedAt ?? now, createdAt: x.createdAt ?? now, body: x.text ?? "", author: { __typename: "User", login: x.author }, repository: { name: x.name, owner: { login: x.owner } }, comments: { nodes: (x.comments ?? []).map(words) }, timelineItems: { nodes: (x.given ?? []).map((g) => ({ createdAt: g.at, actor: { login: g.by }, assignee: { login: g.to } })) } })) });
      say({ data: query.startsWith("query Named") ? { issues: of("Issue"), pulls: of("PullRequest") } : { talks: of("Discussion") } });
      return true;
    }
    if (query.startsWith("query Open")) {
      const all = pulls.filter((x) => same(x, v.owner, v.name) && v.states.includes(stateOf(x))).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      say({ data: { repository: { viewerPermission: world.permission ?? "WRITE", pullRequests: { totalCount: all.length, ...fifty(all, v.after) } } } });
      return true;
    }
    // Words in quotes are looked for in the title. A branch by how it begins, an author by the whole name.
    if (query.startsWith("query Find")) {
      const [, author] = /author:(\S+)/.exec(v.q) ?? [];
      const [, head] = /head:(\S+)/.exec(v.q) ?? [];
      const words = [...v.q.matchAll(/"([^"]*)"/g)].map((m) => m[1].toLowerCase());
      const [, is] = /^repo:\S+ is:pr (is:open|is:merged|is:closed is:unmerged) /.exec(v.q) ?? [];
      const state = { "is:open": "OPEN", "is:merged": "MERGED", "is:closed is:unmerged": "CLOSED" }[is];
      if (!state || !v.q.startsWith(`repo:${v.owner}/${v.name} `)) fail(`fake gh got a search of something else: ${v.q}`);
      if (author && !pulls.some((x) => x.author === author)) fail("gh: The listed users cannot be searched either because the users do not exist or you do not have permission to view the users.");
      const all = pulls.filter((x) => same(x, v.owner, v.name) && stateOf(x) === state && (author ? x.author === author : head ? (x.branch ?? "").startsWith(head) : words.every((w) => x.title.toLowerCase().includes(w)))).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      say({ data: { repository: { id: "R1" }, search: fifty(all, v.after) } });
      return true;
    }
    const p = pulls.find((x) => same(x, v.owner, v.name) && x.number === v.number);
    if (p && query.startsWith("query Older")) {
      say({ data: { repository: { pullRequest: { commits: hundred(commitsOf(p), Number(v.before)) } } } });
      return true;
    }
    if (p && query.startsWith("query Story")) {
      const all = commitsOf(p);
      const replaced = pushesOf(p).filter((x) => x.forced).map((x) => ({ createdAt: x.at, actor: { login: x.by }, beforeCommit: x.before && { oid: x.before }, afterCommit: x.after && { oid: x.after } }));
      say({ data: { repository: { pullRequest: { createdAt: p.createdAt ?? p.updatedAt ?? "2026-12-22T10:00:00Z", headRefOid: tip(p), headRefName: p.branch, baseRefOid: baseOf(p), isCrossRepository: p.fork ?? false, author: { login: p.author }, commits: hundred(all, all.length), timelineItems: { nodes: replaced } } } } });
      return true;
    }
    if (!p) fail(`gh: Could not resolve to a PullRequest with the number of ${v.number}.`);
    const styles = p.styles ?? ["squash", "merge", "rebase"];
    say({
      data: {
        repository: {
          squashMergeAllowed: styles.includes("squash"), mergeCommitAllowed: styles.includes("merge"), rebaseMergeAllowed: styles.includes("rebase"),
          viewerDefaultMergeMethod: styles[0].toUpperCase(), viewerPermission: p.permission ?? "WRITE",
          pullRequest: { ...node(p, true), body: p.text ?? "", baseRefName: p.base ?? "main", mergedAt: p.mergedAt ?? null, isCrossRepository: p.fork ?? false },
        },
      },
    });
    return true;
  }

  const [, owner, name, area, ...rest] = path.split("?")[0].split("/");
  const query = new URLSearchParams(path.split("?")[1] ?? "");
  const since = query.get("since") ?? "";
  const p = pulls.find((x) => same(x, owner, name) && x.number === Number(rest[0]));
  const at = rest.slice(1).join("/");
  if (area === "activity") {
    const ref = query.get("ref");
    const its = pulls.filter((x) => same(x, owner, name) && !x.fork && `refs/heads/${x.branch}` === ref).sort((a, b) => b.number - a.number)[0];
    say((its ? pushesOf(its) : []).map((x) => ({ ref, timestamp: x.at, actor: { login: x.by }, before: x.before ?? "0".repeat(40), after: x.after, activity_type: x.forced ? "force_push" : x.before ? "push" : "branch_creation" })).reverse());
    return true;
  }
  if (area === "actions") {
    const run = Number(rest[1]);
    const checks = pulls.filter((x) => same(x, owner, name)).flatMap((x) => x.checks ?? []);
    if (rest[0] === "jobs") {
      const c = checks.find((x) => x.runId === Math.floor(run / 100));
      say(c.log ?? "2026-12-22T10:00:00.1234567Z \u001b[31mError: totals are wrong\u001b[0m\n");
    } else if (method === "POST") {
      for (const c of checks) if (c.runId === run && (c.state === "failed" || rest[2] === "rerun")) c.state = "running";
      wrote({});
    } else say({ jobs: checks.filter((c) => c.runId === run).map((c, n) => ({ id: run * 100 + n, name: c.name, conclusion: c.state === "failed" ? "failure" : "success" })) });
    return true;
  }
  if (area === "pulls" && rest.length === 0) {
    if (method === "GET" && query.get("state") === "closed") say(pulls.filter((x) => same(x, owner, name) && !open(x)).map((x) => ({ number: x.number, title: x.title, user: user(x.author), merged_at: x.state === "merged" ? (x.mergedAt ?? now) : null })));
    else if (method === "GET" && query.get("state") === "all") say(pulls.filter((x) => same(x, owner, name) && !x.fork && `${owner}:${x.branch}` === query.get("head")).sort((a, b) => b.number - a.number).map((x) => ({ number: x.number, state: open(x) ? "open" : "closed" })));
    else if (method === "GET") say(pulls.filter((x) => same(x, owner, name) && open(x) && `${owner}:${x.branch}` === query.get("head")).map((x) => ({ number: x.number })));
    else {
      if (pulls.some((x) => same(x, owner, name) && open(x) && x.branch === body.head)) {
        say({ message: "Validation Failed", errors: [{ message: `A pull request already exists for ${owner}:${body.head}.` }] });
        fail("gh: Validation Failed (HTTP 422)");
      }
      const number = Math.max(0, ...pulls.map((x) => x.number)) + 1;
      pulls.push({ owner, name, number, title: body.title, text: body.body, author: login, branch: body.head, base: body.base, draft: body.draft, state: "open", createdAt: now, updatedAt: now });
      wrote({ number });
    }
    return true;
  }
  if (!p) fail("gh: Not Found (HTTP 404)");
  const add = (list, value) => {
    const c = { id: nextId(), user: user(login), created_at: now, updated_at: now, html_url: `https://github.com/${owner}/${name}/pull/${p.number}#${world.lastId}`, ...value };
    (p[list] ??= []).push(c);
    p.updatedAt = now;
    wrote(c);
  };
  /** GitHub takes a comment only on a line it shows. */
  const inDiff = (c) => {
    const diff = p.diff ?? (world.real ? changesOf(p) : null);
    if (diff === null || body.commit_id !== tip(p)) return;
    const lines = shownOf(diff)[c.path];
    const there = (side, line) => lines?.[side ?? "RIGHT"].includes(line);
    if (!there(c.side, c.line) || (c.start_line && !there(c.start_side ?? c.side, c.start_line))) fail("gh: Validation Failed: pull_request_review_thread.line must be part of the diff (HTTP 422)");
  };
  const list = (name) => [(p[name] ?? []).filter((c) => (c.updated_at ?? c.submitted_at ?? "") >= since).map(from)];
  if (at === "" && method === "PATCH") {
    Object.assign(p, { text: body.body, updatedAt: now });
    wrote({ number: p.number });
  } else if (area === "issues") method === "POST" ? add("comments", { body: body.body }) : say(list("comments"));
  else if (at === "files") say([filesOf(p.diff ?? changesOf(p))]);
  else if (at === "comments" && method === "POST") {
    inDiff(body);
    add("lines", { path: body.path, line: body.line, side: body.side, start_line: body.start_line ?? null, start_side: body.start_side ?? null, body: body.body });
  } else if (at === "comments") say(list("lines").map((l) => l.map((c) => ({ ...c, ...(c.line && tip(p) !== (c.on ?? tip(p)) ? { line: null, original_line: c.line } : {}) }))));
  else if (at.endsWith("/replies")) add("lines", { ...Object.fromEntries(["path", "line", "side", "start_line", "start_side", "on"].flatMap((k) => { const first = (p.lines ?? []).find((c) => c.id === Number(rest[2])); return first?.[k] === undefined ? [] : [[k, first[k]]]; })), body: body.body, in_reply_to_id: Number(rest[2]) });
  else if (at === "reviews" && method === "GET") say([(p.reviews ?? []).map(from)]);
  else if (at === "reviews") {
    if (body.event !== "COMMENT" && p.author === login) fail("gh: Can not approve your own pull request (HTTP 422)");
    (body.comments ?? []).forEach(inDiff);
    for (const c of body.comments ?? []) (p.lines ??= []).push({ id: nextId(), user: user(login), created_at: now, updated_at: now, html_url: `https://github.com/${owner}/${name}/pull/${p.number}#${world.lastId}`, start_line: null, ...c, on: tip(p) });
    p.reviewers = (p.reviewers ?? []).filter((who) => who !== login); // GitHub takes the answer for the asked review
    add("reviews", { body: body.body, state: { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }[body.event], submitted_at: now, sent: body.comments });
  }
  else if (at === "merge") {
    if (body.sha !== tip(p)) fail("gh: Head branch was modified. Review and try the merge again. (HTTP 409)");
    if (p.blocked) fail("gh: At least 1 approving review is required by reviewers with write access. (HTTP 405)");
    if (!(p.styles ?? ["squash", "merge", "rebase"]).includes(body.merge_method)) fail("gh: Merge commits are not allowed on this repository. (HTTP 405)");
    if (world.real) land(p, body.commit_title ?? `${p.title} (#${p.number})`, login);
    Object.assign(p, { headSha: tip(p), state: "merged", mergedAt: now, updatedAt: now });
    wrote({ sha: "merged1", merged: true });
  } else if (args.some((a) => a.includes(".diff"))) say(p.diff ?? (world.real ? changesOf(p) : ""));
  else fail(`fake gh does not know: ${method} ${path}`);
  return true;
}

const hub = (p, args, env = {}) => execFileSync("git", args, { cwd: join(dirname(process.env.FAKE_GH), "hub/github.com", p.owner, `${p.name}.git`), encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
const changesOf = (p) => hub(p, ["diff", `${p.base ?? "main"}...${tip(p)}`]);
const baseOf = (p) => {
  try {
    return hub(p, ["rev-parse", "--verify", "-q", `refs/heads/${p.base ?? "main"}`]).trim();
  } catch {
    return "sha0";
  }
};
/** What its branch has more than the one it goes into, oldest first. */
function commitsOf(p) {
  const out = hub(p, ["log", "--reverse", "--topo-order", "--shortstat", "--format=%x01%H%x1f%an%x1f%cI%x1f%P%x1f%s%x1f%b%x02", tip(p), "--not", `refs/heads/${p.base ?? "main"}`, "--"]);
  return out.split("\x01").slice(1).map((one) => {
    const [words, stat = ""] = one.split("\x02");
    const [oid, by, at, parents, messageHeadline, messageBody] = words.split("\x1f");
    const n = (what) => Number(new RegExp(`(\\d+) ${what}`).exec(stat)?.[1] ?? 0);
    return { oid, messageHeadline, messageBody: messageBody.trim(), committedDate: new Date(at).toISOString(), additions: n("insertion"), deletions: n("deletion"), author: { name: by, user: null }, parents: { nodes: parents.split(" ").filter(Boolean).slice(0, 2).map((x) => ({ oid: x })) } };
  });
}
/** What was sent, and what came to the branch since that was written down. */
function pushesOf(p) {
  const at = p.createdAt ?? p.updatedAt ?? "2026-12-22T10:00:00Z";
  const all = p.pushes ?? [];
  const last = all.at(-1)?.after ?? null;
  return last === tip(p) ? all : [...all, { at: all.length > 0 ? (p.updatedAt ?? at) : at, by: p.author, before: last, after: tip(p), forced: false }];
}
/** The numbers of the shown lines, by file and side. */
function shownOf(diff) {
  const out = {};
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const path = /^\+\+\+ b\/(.*)$/m.exec(part)?.[1] ?? /^--- a\/(.*)$/m.exec(part)?.[1];
    if (!path) continue;
    const at = (out[path] = { LEFT: [], RIGHT: [] });
    let [old, now] = [0, 0];
    for (const l of part.slice(part.search(/^@@ /m)).split("\n")) {
      const hunk = /^@@ -(\d+)\S* \+(\d+)/.exec(l);
      if (hunk) [old, now] = [Number(hunk[1]), Number(hunk[2])];
      else if (l[0] === "+") at.RIGHT.push(now++);
      else if (l[0] === "-") at.LEFT.push(old++);
      else if (l[0] === " ") (at.RIGHT.push(now++), at.LEFT.push(old++));
    }
  }
  return out;
}
/** The same changes, file by file. */
const filesOf = (diff) =>
  diff.split(/^(?=diff --git )/m).filter(Boolean).map((part) => {
    const [, before, filename] = /^diff --git a\/(.*?) b\/(.*)$/m.exec(part);
    const at = part.search(/^@@ /m);
    const patch = at < 0 ? undefined : part.slice(at).trimEnd();
    const n = (sign) => (patch ?? "").split("\n").filter((l) => l[0] === sign).length;
    return { filename, status: /^new file/m.test(part) ? "added" : /^deleted file/m.test(part) ? "removed" : /^rename from/m.test(part) ? "renamed" : "modified", ...(before === filename ? {} : { previous_filename: before }), additions: n("+"), deletions: n("-"), changes: n("+") + n("-"), ...(patch === undefined ? {} : { patch }) };
  });
/** As one commit on the branch it goes to. */
function land(p, title, by) {
  const base = `refs/heads/${p.base ?? "main"}`;
  const who = { GIT_AUTHOR_NAME: by, GIT_AUTHOR_EMAIL: `${by}@example.com`, GIT_COMMITTER_NAME: by, GIT_COMMITTER_EMAIL: `${by}@example.com` };
  const tree = hub(p, ["merge-tree", "--write-tree", base, tip(p)]).split("\n")[0];
  hub(p, ["update-ref", base, hub(p, ["commit-tree", tree, "-p", base, "-m", title], who).trim()]);
}
/** What its branch is at on the made-up GitHub, unless the test says something else. */
function tip(p) {
  if (p.headSha) return p.headSha;
  try {
    // The branch of a fork is not among ours, GitHub keeps it under the number.
    return hub(p, ["rev-parse", "--verify", "-q", p.fork ? `refs/pull/${p.number}/head` : `refs/heads/${p.branch}`]).trim();
  } catch {
    return "sha1";
  }
}

/** A page as GitHub gives it. The made-up cursor is a place in the list. */
function fifty(all, after) {
  const from = Number(after ?? 0);
  return { pageInfo: { endCursor: String(from + 50), hasNextPage: all.length > from + 50 }, nodes: all.slice(from, from + 50).map((x) => ({ ...node(x), baseRefName: x.base ?? "main", isCrossRepository: x.fork ?? false })) };
}
/** The last hundred before that place. */
function hundred(all, before) {
  const from = Math.max(0, before - 100);
  return { totalCount: all.length, pageInfo: { startCursor: String(from), hasPreviousPage: from > 0 }, nodes: all.slice(from, before).map((commit) => ({ commit })) };
}

const open = (p) => (p.state ?? "open") === "open";
function node(p, all = false) {
  const checks = p.checks ?? [];
  const state = checks.some((c) => c.state === "failed") ? "FAILURE" : checks.some((c) => c.state === "running") ? "PENDING" : "SUCCESS";
  const contexts = { nodes: checks.map((c) => (c.runId ? { __typename: "CheckRun", name: c.name, status: c.state === "running" ? "IN_PROGRESS" : "COMPLETED", conclusion: c.state === "running" ? null : c.state === "skipped" ? "SKIPPED" : STATE[c.state], startedAt: "2026-12-22T10:00:00Z", completedAt: c.state === "running" ? null : "2026-12-22T10:00:38Z", detailsUrl: "https://github.com/run", isRequired: c.required ?? false, checkSuite: { workflowRun: { databaseId: c.runId } } } : { __typename: "StatusContext", context: c.name, state: STATE[c.state], targetUrl: null, isRequired: c.required ?? false })) };
  return { id: `node-${p.number}`, mergeable: p.mergeable ?? "MERGEABLE", mergeStateStatus: p.blocked ? "BLOCKED" : p.behind ? "BEHIND" : p.draft ? "DRAFT" : "CLEAN", number: p.number, title: p.title, url: `https://github.com/${p.owner}/${p.name}/pull/${p.number}`, isDraft: p.draft ?? false, state: (p.state ?? "open").toUpperCase(), updatedAt: p.updatedAt ?? "2026-12-22T10:00:00Z", mergedAt: p.mergedAt ?? null, headRefName: p.branch ?? `branch-${p.number}`, headRefOid: tip(p), reviewDecision: p.review ?? null, author: { login: p.author }, repository: { name: p.name, owner: { login: p.owner } }, commits: { nodes: [{ commit: { author: { name: "Somebody", user: { login: p.headBy ?? p.author } }, statusCheckRollup: checks.length === 0 ? null : { state, ...(all ? { contexts } : {}) } } }] } };
}
const stateOf = (p) => (p.state ?? "open").toUpperCase();
